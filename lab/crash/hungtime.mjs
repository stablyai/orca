/* Scratch: how long a stopped (hung) daemon keeps a new app start waiting, on Node and on Bun. */
import * as d from './drive.mjs'
const { step, run, sleep, until } = d
const open = async () => {
  await d.start()
  await d.openProject.quick()
}
d.profile()
d.policy(process.env.ARM)
await step('hung', async (n) => {
  await open()
  await sleep(2500)
  await d.clear()
  await run('true')
  const old = d.wantArm(process.env.ARM)
  n.old = `${old.kind}:${old.pid}`
  await d.quit()
  process.kill(old.pid, 'SIGSTOP')
  const t = Date.now()
  let ended = 0
  const watch = setInterval(() => {
    const l = d.daemon().list
    if (!ended && !l.some((x) => x.pid === old.pid)) {
      ended = Date.now() - t
      n.oldGoneMs = ended
    }
    const x = l.find((y) => y.pid !== old.pid)
    if (x && !n.next) {
      n.next = `${x.kind}:${x.pid}`
      n.nextMs = Date.now() - t
    }
  }, 100)
  await d.start()
  n.openMs = Date.now() - t
  const seen = d.openProject.quick().then(
    () => (n.projectMs = Date.now() - t),
    (e) => (n.projectError = `${Date.now() - t} ms ${e.message.slice(0, 80)}`)
  )
  await until('a prompt', async () => /\$/.test(await d.screen()), 150000, 200).then(
    () => (n.promptMs = Date.now() - t),
    (e) => (n.noPrompt = e.message.slice(0, 80))
  )
  await seen
  clearInterval(watch)
  n.markers = d.markers()
  n.log = d.daemonLines().slice(-6)
})
await d.quit().catch(() => {})
