/* ../RULE-copy.md: one click on Update, 1.4.900 to 1.4.901, both with the late-copy fix. Every 5th round has a slowed unpack. */
import fs from 'node:fs'
import * as d from './drive.mjs'
import * as k from './kind.mjs'
const { OLD, APPFILE, ROUNDS } = process.env,
  FLAG = '/tmp/offer-update',
  SLOW = '/tmp/slow-unpack',
  LOCK = `${k.CACHE}/.cli-registration.lock`,
  { sleep, sh } = d
d.profile()
d.policy('node')
const mains = () =>
  d
    .procs()
    .filter((p) => /\.mount_[^/]+\/orca-ide$/.test(p.exe) && !/--type=|daemon-entry/.test(p.cmd))
    .map((p) => p.pid)
const look = () => ({
  lock: fs.existsSync(LOCK),
  copies: k.copies(),
  unpacking: d
    .procs()
    .filter((p) => /--appimage-extract/.test(p.cmd) && !/bash/.test(p.exe))
    .map((p) => p.pid),
  mains: mains(),
  daemon: d.daemon().list.map((p) => p.exe)
})
const watch = (events, t0) => {
  let last = '',
    on = true
  const loop = (async () => {
    while (on) {
      const s = look(),
        j = JSON.stringify(s)
      if (j !== last) {
        last = j
        events.push({ t: (Date.now() - t0) / 1000, ...s })
      }
      await sleep(40)
    }
  })()
  return async () => {
    on = false
    await loop
  }
}
let n = 0,
  setups = 0
while (n < +ROUNDS && setups < 4) {
  const r = { n: n + 1, slow: (n + 1) % 5 === 0, events: [] }
  let stop
  try {
    fs.rmSync(FLAG, { force: true })
    fs.rmSync(SLOW, { force: true })
    sh(`rm -rf ${d.HOME}/.cache`)
    fs.copyFileSync(OLD, APPFILE)
    fs.chmodSync(APPFILE, 0o755)
    await d.start()
    await d.openProject.quick()
    await d.until('the copy', () => k.copies().length > 0, 240000, 500)
    await sleep(2000)
    await d.quit()
    d.stopDaemon()
    await k.usable()
    await k.five()
    r.from = await d.api('window.api.updater.getVersion()')
    r.before = look()
    const shells = d.pids(),
      left = d.app.child
    fs.writeFileSync(FLAG, '')
    await d.until(
      'an update',
      async () => {
        const s = await d.api('window.api.updater.getStatus()')
        if (s.state !== 'available') {
          await d.api('window.api.updater.check()')
          await sleep(1500)
        }
        r.offered = s.version
        return s.state === 'available'
      },
      60000
    )
    if (r.slow) {
      fs.writeFileSync(SLOW, '')
    }
    const button = d.app.page.getByRole('button', { name: /^Update/ }).first()
    await button.waitFor({ timeout: 15000 })
    const t0 = Date.now(),
      at = () => (Date.now() - t0) / 1000
    left.once('exit', () => {
      r.oldExit = at()
      fs.rmSync(SLOW, { force: true })
    })
    stop = watch(r.events, t0)
    r.clicked = true
    await button.click()
    await d.until('the old app to end', () => r.oldExit, 120000, 20)
    await d.until('the new app', () => mains().some((p) => !r.before.mains.includes(p)), 60000, 20)
    void d.app.browser.close().catch(() => {})
    await sleep(30000)
    r.after = look()
    r.sha = sh(`sha256sum ${APPFILE}`).slice(0, 64)
    r.same = d.pids() === shells
    await stop()
    stop = null
    for (const p of mains()) {
      process.kill(p, 'SIGTERM')
    }
    await d.until('the new app to end', () => mains().length === 0, 60000)
    await sleep(1500)
    await d.start({ foreground: false })
    r.to = await d.api('window.api.updater.getVersion()')
    await d.until('the tabs', async () => (await d.tabs().count()) >= 5, 30000)
    await d.pick(0)
    await d.run('echo back-$((40+2))')
    await d.see(/back-42/, 15000)
    r.works = true
    r.sameLater = d.pids() === shells
    r.later = look()
    await d.quit()
  } catch (e) {
    r.error = String(e.message ?? e).slice(0, 500)
    await d.shot(`bad-${n + 1}-${setups}`).catch(() => {})
    sh(`cp -r ${d.UD}/logs ${d.OUT}/bad-${n + 1}-${setups}-logs`, false)
  }
  await stop?.()
  sh(`tail -c 200000 ${d.UD}/logs/*.log > ${d.OUT}/round-${n + 1}.log`, false)
  if (r.clicked) {
    n++
  } else {
    setups++
  }
  d.log({ ...r, events: r.events.length })
  fs.appendFileSync(`${d.OUT}/rounds.jsonl`, `${JSON.stringify(r)}\n`)
  for (const p of mains()) {
    try {
      process.kill(p, 'SIGKILL')
    } catch {}
  }
  sh('pkill -9 -f -- --appimage-extract', false)
  await sleep(2000)
  d.stopDaemon()
}
d.log({ rounds: n, setups })
process.exit(0)
