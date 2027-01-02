/* Diagnosis, no verdict: the app's own updater, FILES[0] to the latest release. HOW=click (one click: download and restart) or wait (restart once the copy is made). LONG=1: follow the first round for 16 minutes. */
import fs from 'node:fs'
import * as d from './drive.mjs'
import * as k from './kind.mjs'
const { FILES, APPFILE, MINUTES, HOW, LONG } = process.env,
  end = Date.now() + +MINUTES * 60000,
  { sleep, sh } = d,
  LOCK = `${k.CACHE}/.cli-registration.lock`
const old = `${d.HOME}/old.AppImage`
d.profile()
d.policy('node')
fs.copyFileSync(FILES.split(' ')[0], old)
fs.chmodSync(old, 0o755)
const mains = () =>
  d
    .procs()
    .filter((p) => /\.mount_[^/]+\/orca-ide$/.test(p.exe) && !/--type=|daemon-entry/.test(p.cmd))
    .map((p) => p.pid)
const place = (pid) => {
  const exe = sh(`readlink /proc/${pid}/exe`, false),
    m = /^.*?\/\.mount_[^/]+/.exec(exe)
  return `${exe.replace(d.HOME, '~')}${m ? (fs.readFileSync('/proc/self/mountinfo', 'utf8').includes(m[0]) ? ' [mount there]' : ' [MOUNT GONE]') : ''}`
}
const look = () => {
  const stages = sh(`ls -d ${k.CACHE}/*/.extract-* 2>/dev/null | wc -l`, false)
  return {
    lock: fs.existsSync(LOCK),
    stages: +stages,
    copies: k.copies().length,
    unpacking: d.procs().filter((p) => /--appimage-extract/.test(p.cmd)).length,
    daemon: d
      .daemon()
      .list.map((p) => `${p.pid} ${place(p.pid)}`)
      .join('; ')
  }
}
// Every change of the above, with seconds since the click.
const watch = (events, t0) => {
  let last = '',
    on = true
  const loop = (async () => {
    while (on) {
      const s = { ...look(), mains: mains().join(' ') },
        j = JSON.stringify(s)
      if (j !== last) {
        last = j
        events.push({ t: (Date.now() - t0) / 1000, ...s })
      }
      await sleep(60)
    }
  })()
  return async () => {
    on = false
    await loop
  }
}
const copyLines = () =>
  fs
    .readFileSync(`${d.OUT}/app-${d.app.n}.log`, 'utf8')
    .split('\n')
    .filter((l) => /appimage-copy|\[daemon\]/.test(l))
    .map((l) => l.slice(0, 300))
let n = 0,
  bad = 0,
  followed = false
while (Date.now() < end && bad < 5) {
  const r = { n: ++n, how: HOW, events: [] }
  let stop
  try {
    sh(`rm -rf ${d.HOME}/.cache`)
    fs.copyFileSync(old, APPFILE)
    fs.chmodSync(APPFILE, 0o755)
    await d.start()
    await d.openProject.quick()
    await d.until('the copy', () => k.copies().length > 0, 240000, 500)
    await sleep(3000)
    await d.quit()
    d.stopDaemon()
    await k.usable()
    await k.five()
    r.before = look()
    r.version = await d.api('window.api.updater.getVersion()')
    const shells = d.pids(),
      t0 = Date.now(),
      left = d.app.child
    left.once('exit', () => (r.oldAppExit = (Date.now() - t0) / 1000))
    await d.api('window.api.updater.check()')
    const offer = await d.until(
      'an update',
      async () => {
        const s = await d.api('window.api.updater.getStatus()')
        return s.state === 'available' && s
      },
      60000
    )
    r.to = offer.version
    stop = watch(r.events, t0)
    if (HOW === 'click') {
      const b = d.app.page.getByRole('button', { name: /^Update/ }).first()
      await b.click()
    } else {
      await d.api('window.api.updater.download()')
    }
    await d
      .until(
        'the download',
        async () =>
          r.oldAppExit || (await d.api('window.api.updater.getStatus()')).state === 'downloaded',
        300000,
        30
      )
      .catch((e) => (r.statusLost = String(e.message).slice(0, 160)))
    r.downloaded = (Date.now() - t0) / 1000
    if (HOW !== 'click') {
      await d.until('the new copy', () => k.copies().length > 1 && !fs.existsSync(LOCK), 120000)
      r.copied = (Date.now() - t0) / 1000
      void d.api('window.api.updater.quitAndInstall({ afterDownload: true })').catch(() => {})
    }
    await d.until('the old app to end', () => r.oldAppExit, 90000)
    await d.until('the new app', () => mains().length === 1, 60000)
    r.newApp = (Date.now() - t0) / 1000
    void d.app.browser.close().catch(() => {})
    r.oldLog = copyLines()
    const long = LONG && !followed
    followed ||= long
    await sleep(long ? 350000 : 60000)
    r.after = look()
    r.sha = sh(`sha256sum ${APPFILE}`).slice(0, 16)
    r.same = d.pids() === shells
    await stop()
    stop = null
    const close = async () => {
      for (const p of mains()) {
        process.kill(p, 'SIGTERM')
      }
      await d.until('the new app to end', () => mains().length === 0, 60000)
      await sleep(1500)
    }
    await close()
    if (long) {
      r.later = []
      for (const [at, stay] of [
        [0, 345000],
        [16 * 60000, 60000]
      ]) {
        await sleep(Math.max(0, t0 + at - Date.now()))
        const s = { at: (Date.now() - t0) / 1000 }
        await d.start({ foreground: false })
        s.version = await d.api('window.api.updater.getVersion()')
        await sleep(stay)
        Object.assign(s, { end: look(), same: d.pids() === shells, said: copyLines() })
        r.later.push(s)
        await d.quit()
      }
    }
  } catch (e) {
    r.error = String(e.message ?? e).slice(0, 500)
    bad++
    await d.shot(`bad-${n}`)
    sh(
      `cp ${d.OUT}/app-${d.app.n}.log ${d.OUT}/bad-${n}.log; cp -r ${d.UD}/logs ${d.OUT}/bad-${n}-logs`,
      false
    )
  }
  await stop?.()
  d.log(r)
  fs.appendFileSync(`${d.OUT}/updates.jsonl`, `${JSON.stringify(r)}\n`)
  for (const p of mains()) {
    try {
      process.kill(p, 'SIGKILL')
    } catch {}
  }
  await sleep(2000)
  d.stopDaemon()
}
d.log({ rounds: n, bad })
process.exit(0)
