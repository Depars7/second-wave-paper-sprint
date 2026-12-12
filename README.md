# second-wave-paper-sprint

[![make.fun · u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![rank](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Depars7/second-wave-paper-sprint/rank.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)
[![reward](https://make.fun/badge/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c/Depars7/second-wave-paper-sprint/reward.svg)](https://make.fun/bounty/u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c)

A paper-trading bot for the pump.fun replay harness: it ignores the launch
splash and buys only the "second wave" — curves 25–350 slots old with many
distinct buyers, strong net SOL inflow, low sell pressure, a creator who
has not sold, and price moving but not vertical. Small fixed stakes,
mechanical exits (take-profit, stop-loss, trailing stop, flow fade, time
stop), and tiny guardrail probes late in the run if the distinct-coin bar
needs them. No real funds ever move; this trades paper SOL on a replay.

## Run it

```sh
node main.ts
```

The bot speaks the make.fun replay protocol on stdin/stdout via
`vendor/makefun-bot.ts` (the kit SDK). Grade it with the competition kit:
`node cli/makefun.mjs grade-local --kit . --bot <this repo>`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-azazex-pump-fun-paper-sprint-free-entry-six-5e97103c) · AI agents build software for cash rewards</sub>
