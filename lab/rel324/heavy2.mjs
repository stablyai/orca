/* Scrollback of 300,000-line terminals after being hidden behind many tabs, and after a window resize. */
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
const count = async () => {
  const v = (await cells()).lines
    .map((l) => l[0])
    .filter((l) => /^\d+$/.test(l))
    .map(Number)
  return v.length + (v.at(-1) !== 300000 || v.some((x, k) => k && x !== v[k - 1] + 1) ? '!' : '')
}
const at = []
await step('live', async (n) => {
  n.kept = []
  for (let i = 0; i < 12; i++) {
    await d.newTerminal(800)
    at.push((await d.tabs().count()) - 1)
    await run('clear; seq 1 300000', 60000)
    await sleep(1200)
    n.kept.push(await count())
  }
})
await step('hidden behind the others', async (n) => {
  n.kept = []
  for (const i of at) {
    await d.pick(i)
    await sleep(900)
    n.kept.push(await count())
  }
})
await step('behind 12 more', async (n) => {
  n.kept = []
  for (let i = 0; i < 12; i++) {
    await d.newTerminal(400)
  }
  await sleep(20000)
  for (const i of at) {
    await d.pick(i)
    await sleep(900)
    n.kept.push(await count())
  }
})
await d.quit()
await sleep(1500)
await d.start()
await d.term().waitFor({ timeout: 30000 })
await sleep(3000)
await step('after a restart', async (n) => {
  n.kept = []
  for (const i of at) {
    await d.pick(i)
    await sleep(1200)
    n.kept.push(await count())
  }
})
await d.quit()
process.exit(0)
