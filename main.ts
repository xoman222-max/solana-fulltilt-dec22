// Full-Tilt Basket: a near-fully-invested paper-trading bot for the solana-bars-1h
// template (bars-replay/v1, ranked by net PnL, prize only above buy-and-hold).
//
// Design, from the postmortem of the previous Solana hourly sprint: that entry sat
// in cash waiting for dips during a broad rally and forfeited ~10pp to the
// buy-and-hold baseline (+0.91% vs +11.5%). So this bot holds ~99.7% exposure
// from the first tradable bar and never times the market into cash. The only
// deviations from the equal-weight baseline are tilts inside the basket:
//
//   1. A prior tilt toward the low-volatility legs (WETH, JITOSOL, SOL) and away
//      from the meme legs, with JITOSOL over SOL (the LST price drifts up against
//      SOL by staking yield). Rebalancing back to fixed weights also harvests a
//      small variance bonus versus buy-and-hold drift.
//   2. As hourly history accumulates inside the window, the target blends the
//      prior with an inverse-volatility weight and a mild vol-adjusted
//      relative-strength (24h momentum) tilt, capped at 24.5% and floored at 5%
//      per symbol so no leg is ever dropped.
//
// Mechanics: targets are recomputed every 12 bars and frozen between rebalances.
// Overweight legs are sold on the rebalance bar; because a sell's proceeds cannot
// fund a buy in the same reply, underweight legs are bought on later bars as the
// cash lands, so exposure dips for at most one bar. A drift band (~0.6% of
// equity) keeps fee drag (10bps fee + 5bps slippage per side) small. Orders use
// a wide slippage bound like the house baseline: pool depth is millions of USDC
// against ~$1-2k orders, so impact is negligible and fills should not be refused
// for an ordinary hourly move. Fully deterministic: no clock, no randomness.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const EXPOSURE = 0.997; // target invested fraction; the rest is a fee/rounding reserve
const CAP = 0.245; // per-symbol cap, just under the harness 2500bps weight cap
const FLOOR = 0.05; // every leg stays held
const REBALANCE_EVERY = 12; // bars between target recomputations
const BAND_BPS = 60n; // ignore drift smaller than 0.6% of equity
const MIN_TRADE_USDC = 25n; // ignore trades under $25
const MAX_SLIPPAGE_BPS = 10_000;

// Prior weights from the dev window's realised hourly volatility (WETH 0.55%,
// SOL/JITOSOL 0.64%, WIF 0.94%, RAY 0.98%, POPCAT 1.00%, FARTCOIN 1.09%), softened
// toward equal weight, plus a JITOSOL-over-SOL staking-drift tilt.
const PRIOR: Record<string, number> = {
  WETH: 0.19,
  JITOSOL: 0.19,
  SOL: 0.15,
  RAY: 0.12,
  WIF: 0.12,
  POPCAT: 0.115,
  FARTCOIN: 0.115,
};

const closes = new Map<string, number[]>();
let target = new Map<string, number>();
let firstTradableSeq = -1;

function normalise(weights: Map<string, number>, total: number): Map<string, number> {
  // Scale to `total`, then iteratively clamp to [FLOOR, CAP] and redistribute.
  const out = new Map(weights);
  for (let iter = 0; iter < 20; iter++) {
    const sum = [...out.values()].reduce((a, b) => a + b, 0);
    if (sum <= 0) break;
    for (const [s, w] of out) out.set(s, (w / sum) * total);
    let clamped = false;
    for (const [s, w] of out) {
      if (w > CAP) { out.set(s, CAP); clamped = true; }
      if (w < FLOOR) { out.set(s, FLOOR); clamped = true; }
    }
    if (!clamped) break;
    // Rescale only the unclamped legs to absorb the clamped difference.
    const fixed = [...out.values()].filter((w) => w === CAP || w === FLOOR).reduce((a, b) => a + b, 0);
    const free = [...out.entries()].filter(([, w]) => w !== CAP && w !== FLOOR);
    const freeSum = free.reduce((a, [, w]) => a + w, 0);
    if (free.length === 0 || freeSum <= 0) break;
    for (const [s, w] of free) out.set(s, (w / freeSum) * Math.max(total - fixed, 0));
  }
  return out;
}

function computeTarget(state: BarsState): Map<string, number> {
  const symbols = state.hello.symbols.map((s) => s.symbol).filter((s) => state.close(s) !== null);
  const prior = new Map(symbols.map((s) => [s, PRIOR[s] ?? 1 / symbols.length]));
  const history = Math.min(...symbols.map((s) => closes.get(s)?.length ?? 0));
  if (history < 13) return normalise(prior, EXPOSURE);

  const vol = new Map<string, number>();
  const zScore = new Map<string, number>();
  for (const s of symbols) {
    const series = closes.get(s)!;
    const look = Math.min(48, series.length - 1);
    const rets: number[] = [];
    for (let i = series.length - look; i < series.length; i++) {
      rets.push(Math.log(series[i] / series[i - 1]));
    }
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    const sd = Math.sqrt(rets.reduce((a, r) => a + (r - mean) ** 2, 0) / rets.length);
    vol.set(s, Math.max(sd, 0.002));
    const momBars = Math.min(24, series.length - 1);
    const mom = Math.log(series[series.length - 1] / series[series.length - 1 - momBars]);
    const z = mom / Math.max(sd * Math.sqrt(momBars), 0.01);
    zScore.set(s, Math.max(-2, Math.min(2, z)));
  }
  const vols = [...vol.values()].sort((a, b) => a - b);
  const medianVol = vols[Math.floor(vols.length / 2)];

  const tilted = new Map<string, number>();
  for (const s of symbols) {
    const invVol = Math.sqrt(medianVol / vol.get(s)!);
    const strength = Math.exp(0.45 * zScore.get(s)!);
    tilted.set(s, prior.get(s)! * invVol * strength);
  }
  const tiltedNorm = normalise(tilted, EXPOSURE);
  const priorNorm = normalise(prior, EXPOSURE);
  const blended = new Map(symbols.map((s) => [s, 0.45 * priorNorm.get(s)! + 0.55 * tiltedNorm.get(s)!]));
  return normalise(blended, EXPOSURE);
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      const meta = state.symbols.get(bar.symbol)!;
      const price = Number(BigInt(bar.c)) / 10 ** meta.price_scale;
      const series = closes.get(bar.symbol) ?? [];
      series.push(price);
      // Only the last 49 closes are ever read (48-bar vol lookback); keep a
      // small margin and drop the rest so memory stays bounded on long windows.
      if (series.length > 96) series.splice(0, series.length - 96);
      closes.set(bar.symbol, series);
    }
    if (state.warmingUp) return [];
    if (firstTradableSeq < 0) firstTradableSeq = state.seq;

    const isRebalance = (state.seq - firstTradableSeq) % REBALANCE_EVERY === 0;
    if (isRebalance || target.size === 0) target = computeTarget(state);
    if (target.size === 0) return [];

    const equity = state.equity;
    const band = (equity * BAND_BPS) / 10_000n;
    const minTrade = MIN_TRADE_USDC * 1_000_000n;
    const threshold = band > minTrade ? band : minTrade;
    const orders: OrderInput[] = [];

    // Sells: only on rebalance bars, trimming legs above target + band.
    if (isRebalance) {
      for (const [symbol, weight] of [...target.entries()].sort()) {
        const held = state.positions.get(symbol);
        if (!held || held.qty === 0n) continue;
        const current = state.value(symbol, held.qty);
        const wanted = BigInt(Math.floor(weight * 1_000_000)) * equity / 1_000_000n;
        if (current <= wanted + threshold) continue;
        const excess = current - wanted;
        const close = state.close(symbol)!;
        const meta = state.symbols.get(symbol)!;
        const exponent = meta.qty_scale + meta.price_scale - state.hello.capital.quote_scale;
        let qty = (excess * 10n ** BigInt(exponent)) / close;
        if (qty > held.qty || excess * 100n >= current * 98n) qty = held.qty;
        if (qty > 0n) orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }

    // Buys: any bar, funded only by cash already on hand (sell proceeds land next
    // bar), most-underweight leg first, keeping a small reserve.
    let avail = state.cash - equity / 500n;
    if (avail > threshold) {
      const deficits = [...target.entries()]
        .map(([symbol, weight]) => {
          const held = state.positions.get(symbol);
          const current = held ? state.value(symbol, held.qty) : 0n;
          const wanted = BigInt(Math.floor(weight * 1_000_000)) * equity / 1_000_000n;
          return { symbol, deficit: wanted - current };
        })
        .filter((d) => d.deficit > threshold)
        .sort((a, b) => (a.deficit === b.deficit ? a.symbol.localeCompare(b.symbol) : a.deficit > b.deficit ? -1 : 1));
      for (const { symbol, deficit } of deficits) {
        if (avail <= threshold || orders.length >= state.hello.caps.max_orders_per_bar) break;
        let amount = deficit < avail ? deficit : avail;
        const room = state.weightRoom(symbol);
        if (amount > room) amount = room;
        if (amount <= threshold) continue;
        orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
        avail -= amount;
      }
    }
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
