/* Step B5, repeated: the running daemon dies again and again. */
import * as d from './drive.mjs'
const { step, run, sleep } = d
d.profile()
d.policy(d.ARM)
await step(
  'start',
  async (n) => {
    await d.start()
    await d.openProject()
    await d.term().waitFor({ timeout: 30000 })
    await sleep(2500)
    await run('true')
    n.daemon = d.wantArm(d.ARM)
  },
  { fatal: true }
)
await step('six crashes in a row', async (n) => {
  n.seen = []
  for (let i = 0; i < 6; i++) {
    const old = d.daemon().list[0],
      t = Date.now()
    if (!old) {
      n.seen.push('no daemon to kill')
      await sleep(5000)
      continue
    }
    process.kill(old.pid, i % 2 ? 'SIGSEGV' : 'SIGKILL')
    const now = await d
      .until('new daemon', () => d.daemon().list.find((x) => x.pid !== old.pid), 30000)
      .catch(() => null)
    const back = Date.now() - t
    await sleep(1500)
    const use = await run('true', 15000).catch((e) => e.message.slice(0, 60))
    n.seen.push([old.kind, '->', now?.kind ?? 'none', back, use, d.markers()])
  }
  n.notices = await d.app.page
    .locator('[data-sonner-toast]:visible, [role=alert]:visible')
    .allInnerTexts()
  n.log = d.daemonLines()
  await d.shot('after-crashes')
})
await step('restart the app', async (n) => {
  await d.quit()
  d.stopDaemon()
  await d.start()
  await d.openProject()
  await sleep(4000)
  await d.newTerminal(2000)
  n.shell = await run('true')
  n.daemon = d.daemon().list
  n.markers = d.markers()
})
await d.quit()
process.exit(0)
