// SCRATCH, CI only: app.mjs <fresh|sigterm|young|kill9|bin|update|updater|updaterOld|downloads>
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  LAB,
  HOME,
  UD,
  APP,
  DOMAIN,
  WORK,
  asset,
  say,
  verdict,
  sh,
  until,
  exact,
  alive,
  install,
  policy,
  profile,
  open,
  appPid,
  quit,
  cli,
  page,
  daemons,
  only,
  stopEverything,
  ready,
  file,
  got,
  terms,
  type,
  term,
  same,
  heavy,
  identity,
  download,
  restart,
  forget,
  failures
} from './mac-app.mjs'
const { arch } = process
async function fresh() {
  install('1.4.324')
  await profile()
  policy(1000, false)
  await open()
  cli(['repo', 'add', '--path', WORK, '--json'])
  await term('a')
  let d = await only('node')
  verdict(d.runtime === 'node', 'before the download the daemon is Node', d.runtime)
  await identity(d, 'node')
  await heavy('a', 'node')
  const n0 = d.pid
  await download()
  verdict((await only()).pid === n0, 'the download does not touch the running daemon')
  await same('after the download')
  forget()
  verdict(await restart(), 'Restart terminals works')
  await term('b')
  d = await only('bun')
  verdict(d.runtime === 'bun', 'the next daemon is the Bun build', d.runtime)
  await identity(d, 'bun')
  await term('c')
  await heavy('b', 'bun')
  await quit()
  await delay(20_000)
  verdict(alive(d.pid) && alive(terms.b.pid), 'daemon and shells outlive the app')
  await open()
  await same('after quit and reopen')
  verdict((await only()).pid === d.pid, 'the same Bun daemon serves on')
  // the switch goes off
  await quit()
  policy(1001, true)
  await open()
  await same('switch off')
  verdict((await only()).pid === d.pid, 'switch off keeps the running daemon', d.runtime)
  forget()
  await restart()
  await term('e')
  d = await only('node')
  verdict(d.runtime === 'node', 'switch off: the next daemon is Node', d.runtime)
  // a Bun copy that breaks after its checks
  await quit()
  policy(1002, false)
  await open()
  await download()
  await quit()
  const copy = ready()[0] && join(ready()[0], '..')
  if (copy) {
    const exe = join(copy, 'app.noindex/Orca Agents.app/Contents/MacOS/Orca Agents')
    writeFileSync(exe, '#!/bin/sh\ntrap "" TERM\nwhile :; do sleep 1; done\n')
    chmodSync(exe, 0o755)
    const s = statSync(exe)
    const [v] = readFileSync(join(copy, 'ready-for'), 'utf8').split('\n')
    writeFileSync(join(copy, 'ready-for'), `${v}\n${s.ino}-${s.size}-${s.mtimeMs}`)
    await open()
    forget()
    const r0 = Date.now()
    await restart()
    await term('f')
    d = await only('node')
    verdict(
      d.runtime === 'node' && Date.now() - r0 < 60_000,
      'a Bun daemon that hangs: Node takes over',
      `${Date.now() - r0} ms incl. restart and terminal`
    )
    const mark = await until(() => markers(), 10_000)
    verdict(/macos-daemon-v3/.test(mark), 'the breaker is written', mark)
    await quit()
    await open()
    await same('after the breaker')
    forget()
    await restart()
    await term('g')
    verdict((await only('node')).runtime === 'node', 'after an app restart it stays Node')
  }
}
async function update() {
  install('1.4.323')
  await profile()
  await open()
  cli(['repo', 'add', '--path', WORK, '--json'])
  await term('a')
  await term('b')
  const old = await only('node')
  await identity(old, '1.4.323 node')
  await type('b', `for i in $(seq 1 100000); do echo $i > ${file('tick')}; sleep 1; done`)
  await delay(3000)
  const b = terms.b
  delete terms.b
  await quit()
  policy(1000, false)
  install('1.4.324')
  await open()
  await same('1.4.323 to 1.4.324')
  const d = await only()
  say('daemon after the update:', JSON.stringify(d))
  const n = Number(got('tick'))
  await delay(4000)
  verdict(
    alive(b.pid) && Number(got('tick')) > n,
    'a running loop goes on through the update',
    `${n} then ${got('tick')}`
  )
  await download()
  await quit()
  await open()
  await same('second start of 1.4.324')
  say('daemon at the second start:', JSON.stringify(await only()))
  verdict(alive(b.pid), 'the loop is still there')
}
/** The way people get it: 1.4.323 finds, downloads and installs 1.4.324 itself. */
async function updater(alsoOld = false) {
  install('1.4.323')
  await profile()
  policy(1000, false, alsoOld)
  await open()
  cli(['repo', 'add', '--path', WORK, '--json'])
  await term('a')
  const old = await only('node')
  say('before:', JSON.stringify(old))
  const status = async () =>
    JSON.stringify((await page('window.api.updater.getStatus()')).value ?? {})
  await page('window.api.updater.check()')
  let s = await until(
    async () => {
      const x = await status()
      return /available|downloaded|error|not-available/.test(x) && !/checking/.test(x) && x
    },
    120_000,
    2000
  )
  say('check:', s)
  if (
    !verdict(
      /1\.4\.\d+/.test(s ?? '') && !/error|not-available/.test(s ?? ''),
      'the released app offers the update',
      s
    )
  ) {
    return
  }
  const next = /1\.4\.(\d+)/.exec(s)[0]
  await page('window.api.updater.download()')
  s = await until(
    async () => {
      const x = await status()
      return /"downloaded"|error/.test(x) && x
    },
    600_000,
    3000
  )
  say('download:', s)
  if (!verdict(/"downloaded"/.test(s ?? ''), 'the update is downloaded', s)) {
    return
  }
  const staged = await until(
    () => ready().find((r) => readFileSync(r, 'utf8').startsWith(next)),
    60_000,
    1000
  )
  verdict(
    Boolean(staged) === alsoOld,
    alsoOld
      ? `the helper of ${next} is fetched with the update, before it is installed`
      : `1.4.323 without its own switch fetches nothing early`
  )
  const before = appPid()
  say('install:', JSON.stringify(await page('window.api.updater.quitAndInstall()', 60_000)))
  const swapped = await until(
    () => sh(`/usr/bin/defaults read ${APP}/Contents/Info CFBundleShortVersionString`) === next,
    300_000,
    1000
  )
  verdict(swapped, `the app replaced itself with ${next}`)
  await until(() => !alive(before), 60_000)
  await delay(5000)
  if (!appPid()) {
    say('it did not reopen by itself (started by a launchd job here)')
  } else {
    say(`it reopened as ${appPid()}`)
    await delay(10_000)
    process.kill(exact(appPid()), 'SIGTERM')
    await delay(6000)
  }
  await open()
  await same('real update')
  const d = await only()
  say('live terminals are now on', JSON.stringify(d))
  if (alsoOld) {
    verdict(d.runtime === 'bun', 'the first start after the update runs on Bun', d.runtime)
  }
  await identity(d, 'after the real update')
  await heavy('a', 'updated')
}
async function downloads() {
  install('1.4.324')
  const good = readFileSync(join(LAB, 'dl/1.4.324', asset)),
    sum = readFileSync(join(LAB, 'dl/1.4.324', `${asset}.sha256`))
  let mode = 'missing',
    asked = 0
  const srv = createServer((q, r) => {
    asked++
    if (mode === 'missing') {
      r.statusCode = 404
      return void r.end()
    }
    if (q.url.endsWith('.sha256')) {
      return void r.end(sum)
    }
    if (mode === 'corrupt') {
      const b = Buffer.from(good)
      b[b.length >> 1] ^= 0xff
      r.setHeader('content-length', b.length)
      return void r.end(b)
    }
    r.setHeader('content-length', good.length)
    r.write(good.subarray(0, good.length >> 1), () => setTimeout(() => r.destroy(), 200))
  })
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok))
  for (mode of ['missing', 'corrupt', 'cut off']) {
    asked = 0
    forget()
    await profile()
    policy(1000, false)
    await open({ ORCA_DAEMON_JIT_RUNTIME_URL: `http://127.0.0.1:${srv.address().port}/${asset}` })
    cli(['repo', 'add', '--path', WORK, '--json'])
    await term('a')
    await until(() => asked > 0, 150_000, 1000)
    await delay(25_000)
    const left = sh(`ls "${UD}/daemon-host/macos" | grep -i staging`)
    verdict(
      asked > 0 && !ready().length && !left,
      `${mode} download: nothing installed, nothing left`,
      `${asked} requests ${left}`
    )
    await same(`${mode} download`)
    forget()
    await restart()
    await term('b')
    verdict((await only('node')).runtime === 'node', `${mode} download: Node goes on serving`)
  }
  srv.closeAllConnections()
  srv.close()
}
const markers = () => sh(`ls "${UD}/runtime/bun-aot-failures" 2>/dev/null`)
const job = (d) =>
  sh(
    `/bin/launchctl print ${DOMAIN}/${d.launchd} 2>&1 | grep -E 'state =|runs =|last exit|last terminating|Could not' | tr -s '\\n\\t' ' '`
  )
/** A fresh profile whose terminals run on `runtime`. */
async function serveOn(runtime, names) {
  forget()
  await profile()
  policy(1000, runtime === 'node')
  await open()
  cli(['repo', 'add', '--path', WORK, '--json'])
  if (runtime === 'bun') {
    await term('first')
    await download()
    forget()
    await restart()
  }
  for (const n of names) {
    await term(n)
  }
  const d = await only(runtime)
  verdict(d.runtime === runtime, `terminals run on ${runtime}`, JSON.stringify(d))
  return d
}
/** kill -9 of the running daemon, three times with the app open and once with it closed. */
async function kill9() {
  install('1.4.324')
  for (const runtime of ['node', 'bun']) {
    let d = await serveOn(runtime, ['k1', 'k2'])
    for (let n = 1; n <= 3; n++) {
      const shells = Object.values(terms).map((x) => x.pid),
        old = d
      process.kill(exact(old.pid), 'SIGKILL')
      const t = Date.now()
      const next = await until(() => daemons().find((x) => x.pid !== old.pid), 90_000, 100)
      const ms = Date.now() - t
      await delay(5000)
      say(
        `${runtime} kill ${n}: next daemon after ${ms} ms on ${next?.runtime ?? 'nothing'}; shells alive ${shells.filter(alive).length} of ${shells.length}; breaker ${markers() || 'none'}`
      )
      say(
        `${runtime} kill ${n}: panes`,
        JSON.stringify(
          (cli(['terminal', 'list', '--json']).result?.terminals ?? []).map((x) => ({
            title: x.title,
            connected: x.connected,
            writable: x.writable,
            status: x.status
          }))
        ).slice(0, 500)
      )
      verdict(next, `${runtime} kill ${n}: a new daemon answers`, `${ms} ms`)
      verdict(shells.every(alive), `${runtime} kill ${n}: the shells live on`)
      forget()
      await term(`after${n}`)
      d = await only()
      if (!d.pid) {
        return
      }
    }
    await quit()
    await delay(3000)
    const shells = Object.values(terms).map((x) => x.pid)
    say(`${runtime} app closed: ${job(d)}`)
    process.kill(exact(d.pid), 'SIGKILL')
    await delay(90_000)
    verdict(
      daemons().length === 0,
      `${runtime}, app closed: launchd does not start it again in 90 s`,
      job(d)
    )
    say(`${runtime} app closed: shells alive ${shells.filter(alive).length} of ${shells.length}`)
    await open()
    forget()
    await term('reopened')
    const again = await only()
    verdict(
      again.pid > 0,
      `${runtime}: reopening the app serves terminals again`,
      `${again.runtime}, breaker ${markers() || 'none'}`
    )
    await quit()
    await stopEverything()
  }
}
/** The app goes to the Bin while its terminals live on, then the Bin is emptied, then the last shell ends. */
async function bin() {
  const trash = join(HOME, '.Trash')
  mkdirSync(trash, { recursive: true })
  for (const runtime of ['node', 'bun']) {
    install('1.4.324')
    const d = await serveOn(runtime, ['t1', 'loop'])
    await type('loop', `for i in $(seq 1 100000); do echo $i > ${file('tick')}; sleep 1; done`)
    await delay(3000)
    const loop = terms.loop.pid,
      shell = terms.t1.pid
    const state = (when) => {
      const l = daemons()
      say(
        `${runtime} ${when}: daemons ${JSON.stringify(l)}; shell ${alive(shell)}, loop ${alive(loop)} at ${got('tick')}; launchd ${job(d)}; footprint ${l[0] ? sh(`sudo /usr/bin/footprint -p ${l[0].pid} 2>/dev/null | grep -m1 -i 'footprint:'`) : '-'}`
      )
      return l
    }
    await quit()
    state('app quit')
    rmSync(join(trash, 'Orca.app'), { recursive: true, force: true })
    sh(`mv ${APP} "${trash}/Orca.app"`)
    await delay(60_000)
    state('60 s in the Bin')
    rmSync(join(trash, 'Orca.app'), { recursive: true, force: true })
    await delay(180_000)
    state('3 min after the Bin was emptied')
    say(
      `${runtime}: other Orca processes: ${sh(`/bin/ps axww -o pid=,args= | grep -iE 'orca' | grep -vE 'grep|lab/macd|/work/|app\\.mjs|daemon-entry' | cut -c1-160 | head -12`) || 'none'}`
    )
    say(
      `${runtime}: start at login: ${sh(`ls ${HOME}/Library/LaunchAgents /Library/LaunchAgents /Library/LaunchDaemons 2>/dev/null | grep -i orca`) || 'nothing'}`
    )
    for (const p of [loop, shell]) {
      if (alive(p)) {
        process.kill(exact(p), 'SIGHUP')
      }
    }
    await delay(60_000)
    const left = state('60 s after the last shell ended')
    say(
      `${runtime}: ${left.length ? 'THE DAEMON STAYS with no app and no shell' : 'the daemon ended by itself'}`
    )
    say(`${runtime}: left on disk: ${sh(`du -sh "${UD}/daemon-host" 2>/dev/null`)}`)
    install('1.4.324')
    await open()
    forget()
    await term('back')
    verdict((await only()).pid > 0, `${runtime}: installing the app again serves terminals`)
    await quit()
    await stopEverything()
  }
  // Finder refuses to bin an open app, a script does not.
  install('1.4.324')
  await serveOn('bun', ['open1'])
  sh(`mv ${APP} "${trash}/Orca.app"`)
  await delay(30_000)
  verdict(
    alive(terms.open1.pid) && daemons().length === 1,
    'binned while open: daemon and shell go on',
    JSON.stringify(daemons())
  )
  say(
    `binned while open: app process ${sh(`/usr/bin/pgrep -f 'Orca.app/Contents/MacOS/Orca' | wc -l`)}`
  )
  sh(`mv "${trash}/Orca.app" ${APP}`)
}
/** SIGTERM to the running daemon: how long until the process is really gone. */
async function sigterm() {
  install('1.4.324')
  for (const runtime of ['node', 'bun']) {
    let d = await serveOn(runtime, ['s1', 's2'])
    const took = []
    for (let n = 1; n <= 20; n++) {
      if (n % 2 === 0) {
        await type(Object.keys(terms)[0], '/usr/bin/yes orca')
        await delay(1500)
      }
      const { pid } = d
      const t = Date.now()
      process.kill(exact(pid), 'SIGTERM')
      const early = await until(() => !alive(pid), 8000, 20)
      if (!early) {
        say(
          `${runtime} SIGTERM ${n}: ${pid} still there after 8 s: ${sh(`/bin/ps -o pid=,ppid=,stat=,etime=,time= -p ${pid}`)}`
        )
        writeFileSync(
          join(LAB, `sigterm-${runtime}-${n}.txt`),
          sh(
            `sudo /usr/bin/sample ${pid} 2 2>&1 | head -400; sudo /usr/sbin/lsof -p ${pid} 2>/dev/null | tail -60; grep '"pid":${pid},' "${UD}/logs/daemon.log" | tail -8`
          )
        )
      }
      const gone = early || (await until(() => !alive(pid), 60_000, 100))
      took.push(gone ? Date.now() - t : 99_999)
      if (!gone) {
        process.kill(exact(pid), 'SIGKILL')
      }
      say(
        `${runtime} SIGTERM ${n}${n % 2 ? '' : ' under output'}: gone after ${took.at(-1)} ms; log: ${sh(`grep '"pid":${pid},' "${UD}/logs/daemon.log" | grep -o '"event":"[a-z-]*"' | tail -3 | tr '\\n' ' '`)}`
      )
      forget()
      await term(`r${n}`)
      d = await only()
      if (!d.pid) {
        verdict(false, `${runtime}: a daemon answers after SIGTERM ${n}`)
        return
      }
    }
    verdict(
      Math.max(...took) < 8000,
      `${runtime}: 20 of 20 daemons end within 8 s of SIGTERM`,
      took.join(' ')
    )
    await quit()
    await stopEverything()
  }
}
const events = (pid) =>
  sh(
    `grep '"pid":${pid},' "${UD}/logs/daemon.log" | grep -oE '"ts":"[^"]*"|"event":"[a-z-]*"' | cut -d'"' -f4 | tail -12 | tr '\\n' ' '`
  )
/** SIGTERM 0 to 400 ms after a daemon says it is ready, before any terminal is open. */
async function young() {
  install('1.4.324')
  for (const runtime of ['node', 'bun']) {
    await serveOn(runtime, ['y'])
    const took = []
    let { pid: old } = await only()
    process.kill(exact(old), 'SIGKILL')
    for (let n = 0; n < 50; n++) {
      const wait = [0, 50, 100, 200, 400][n % 5]
      const isReady = () =>
        Number(
          /"pid":(\d+)/.exec(sh(`grep '"event":"ready"' "${UD}/logs/daemon.log" | tail -1`))?.[1]
        )
      let pid = await until(() => isReady() !== old && isReady(), 6000, 10)
      if (!pid) {
        cli(['terminal', 'create', '--worktree', `path:${WORK}`, '--title', `y${n}`, '--json'])
        pid = await until(() => isReady() !== old && isReady(), 60_000, 10)
      }
      if (!pid) {
        verdict(false, `${runtime}: a daemon answers before round ${n}`)
        break
      }
      await delay(wait)
      const t = Date.now()
      const was = alive(pid)
      if (was) {
        process.kill(exact(pid), 'SIGTERM')
      }
      const early = await until(() => !alive(pid), 10_000, 20)
      took.push(early ? Date.now() - t : 99_999)
      if (!early) {
        say(
          `${runtime} young ${n} (+${wait} ms): ${pid} STILL THERE after 10 s: ${sh(`/bin/ps -o pid=,ppid=,stat=,etime=,time= -p ${pid}`)} ${events(pid)}`
        )
        writeFileSync(
          join(LAB, `young-${runtime}-${n}.txt`),
          sh(
            `sudo /usr/bin/sample ${pid} 2 2>&1 | head -500; sudo /usr/sbin/lsof -p ${pid} 2>/dev/null | tail -60`
          )
        )
        const later = await until(() => !alive(pid), 60_000, 200)
        say(
          `${runtime} young ${n}: ${later ? `gone after ${Date.now() - t} ms` : 'NEVER ENDS, killed'}`
        )
        if (!later) {
          process.kill(exact(pid), 'SIGKILL')
        }
      } else if (n < 5) {
        say(
          `${runtime} young ${n} (+${wait} ms): alive ${was}, gone after ${took.at(-1)} ms; ${events(pid)}`
        )
      }
      old = pid
    }
    verdict(
      took.length === 50 && Math.max(...took) < 10_000,
      `${runtime}: 50 young daemons end within 10 s of SIGTERM`,
      took.join(' ')
    )
    await quit()
    await stopEverything()
  }
}
const updaterOld = () => updater(true)
const part = process.argv[2]
say(`#### app ${part} on macOS ${sh('sw_vers -productVersion')} ${arch}`)
try {
  await { fresh, sigterm, young, kill9, bin, update, updater, updaterOld, downloads }[part]()
} catch (e) {
  verdict(false, `${part} ended early`, e.stack)
}
await stopEverything()
sh(`cp -R "${UD}/logs" "${LAB}/logs-${part}" 2>/dev/null`)
say(`app ${part}: ${failures() ? `${failures()} FAILED` : 'all passed'}`)
process.exit(failures() ? 1 : 0)
