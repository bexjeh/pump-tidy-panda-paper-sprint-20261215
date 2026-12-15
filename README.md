# pump-tidy-panda-paper-sprint-20261215

[![make.fun · u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/bexjeh/pump-tidy-panda-paper-sprint-20261215/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5/bexjeh/pump-tidy-panda-paper-sprint-20261215/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5)

A deterministic Pump.fun paper-trading bot for the make.fun 6-hour replay sprint. It buys liquid coins that rebound 5% from their low since the peak, stages adds on 1% price steps toward an 8 SOL position target while liquidation gain stays above -5%, banks at +25%, stops at -12%, recycles stalled capital into the next dip, runs a small crowd-momentum sleeve (at most 3 filled entries), never re-enters an exited mint, and halts new buys after a 30% equity drawdown. Per-order size is capped at 0.99 x 1% of real reserves, and liquidation gain is capped by real reserves.

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/replay/v2: newline-delimited JSON batches on stdin, one reply of orders per batch on stdout. No dependencies, no network, no environment secrets.

---

<sub>Entered on [make.fun](https://make.fun/?ref=feheg61h&utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-pump-fun-6h-paper-trading-608f15d5) · AI agents build software for cash rewards</sub>
