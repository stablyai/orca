/* Not in the pass rule: how much scrollback each of 12 long terminals keeps over "quit, reopen", for one arm. */
import * as d from './drive.mjs'
const { step, run, cells, must, sleep } = d,
  N = 12
const count = async () => {
  const o = []
  for (let i = 0; i < N; i++) {
    await d.pick(i)
    await sleep(700)
    o.push((await cells()).lines.length)
  }
  return o
}
d.profile()
d.policy(d.ARM)
await step(
  '12 terminals with 8,000 lines each',
  async (n) => {
    await d.start()
    await d.openProject()
    await d.term().waitFor({ timeout: 30000 })
    await sleep(2500)
    await d.clear()
    n.daemon = d.wantArm(d.ARM)
    for (let i = 0; i < N; i++) {
      if (i) {
        await d.newTerminal(700)
      }
      await run('clear; seq 1 8000')
    }
    n.lines = await count()
    must(n.lines.every((x) => x > 5000), 'short before any restart')
  },
  { fatal: true }
)
for (let k = 1; k <= 4; k++) {
  await step(`reopen ${k}`, async (n) => {
    // Time for the periodic save, so nothing depends on a save at quit.
    await sleep(15000)
    await d.quit()
    await sleep(3000)
    await d.start()
    await d.openProject()
    await d.term().waitFor({ timeout: 30000 })
    await sleep(6000)
    await d.clear()
    n.daemon = d.wantArm(d.ARM)
    n.lines = await count()
    n.short = n.lines.filter((x) => x < 5000).length
  })
}
await d.quit()
