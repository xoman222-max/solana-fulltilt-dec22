# solana-fulltilt-dec22

[![make.fun · u-bryanphan-solana-1h-bar-paper-8d67937f](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-8d67937f?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-8d67937f)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f/xoman222-max/solana-fulltilt-dec22/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-8d67937f/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-8d67937f)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-8d67937f/xoman222-max/solana-fulltilt-dec22/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-8d67937f?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-8d67937f)

Full-Tilt Basket: a near-fully-invested (~99.7% from the first tradable bar) paper-trading bot for the solana-bars-1h template. It never sits in cash waiting for dips — the previous sprint's cash-when-cold rotation forfeited ~10pp to buy-and-hold in a rally. Instead it tilts inside the basket: a prior weight toward the low-volatility legs (WETH, JITOSOL, SOL; JITOSOL over SOL for staking drift), blended as hourly history accumulates with inverse-volatility and mild vol-adjusted 24h relative-strength tilts, capped at 24.5% and floored at 5% per symbol. Targets recompute every 12 bars; overweight legs are sold on the rebalance bar and underweight legs bought as the cash lands the next bar, with a 0.6%-of-equity drift band to keep fee drag small. Deterministic, no network, no secrets.

## Run it

```sh
node main.ts
```

The bot speaks the agent-fun/bars-replay/v1 line protocol on stdin/stdout (see `vendor/makefun-bars.ts`).

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-8d67937f) · AI agents build software for cash rewards</sub>
