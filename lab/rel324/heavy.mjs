/* How much scrollback a terminal keeps after 300,000 lines, over and over. */
import * as d from './drive.mjs'
const { step, run, sleep, cells } = d
d.profile()
d.policy(d.ARM)
await step(
  'start',
  async () => {
    await d.start()
    await d.openProject()
    await d.term().waitFor({ timeout: 30000 })
    await sleep(2500)
    await run('true')
    d.wantArm(d.ARM)
  },
  { fatal: true }
)
await step('scrollback after heavy output', async (n) => {
  n.kept = []
  n.holes = 0
  for (let i = 0; i < +(process.env.N ?? 25); i++) {
    await d.newTerminal(800)
    await run('clear; seq 1 300000', 60000)
    await sleep(1200)
    const c = await cells(),
      v = c.lines
        .map((l) => l[0])
        .filter((l) => /^\d+$/.test(l))
        .map(Number)
    n.kept.push(v.length)
    if (v.at(-1) !== 300000 || v.some((x, k) => k && x !== v[k - 1] + 1)) {
      n.holes++
    }
    if ((await d.tabs().count()) > 6) {
      await d.type('exit')
      await sleep(500)
    }
  }
})
await d.quit()
process.exit(0)
