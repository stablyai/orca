/* ../RULE-own.md */
import fs from 'node:fs'
import * as d from './drive.mjs'
import * as k from './kind.mjs'
const { OLD, NEW, APPFILE, ROUNDS, TRIAL } = process.env,
  { sleep, sh } = d
const MOVED = `${d.HOME}/moved/Orca.AppImage`
let file = APPFILE
const wrap = () => {
  const to = `${d.HOME}/open.sh`
  fs.writeFileSync(
    to,
    `#!/bin/sh\nexec systemd-run --user --scope --quiet --collect -- "${file}" "$@"\n`
  )
  fs.chmodSync(to, 0o755)
  d.setApp(to)
}
const put = (from) => {
  fs.copyFileSync(from, `${file}.new`)
  fs.chmodSync(`${file}.new`, 0o755)
  fs.renameSync(`${file}.new`, file)
}
const mounts = () => fs.readFileSync('/proc/self/mountinfo', 'utf8')
const place = (pid) => {
  const exe = sh(`readlink /proc/${pid}/exe`, false),
    m = /^.*?\/\.mount_[^/]+/.exec(exe)
  return {
    pid,
    exe,
    on: m
      ? mounts().includes(m[0])
        ? 'mount'
        : 'mount gone'
      : fs.existsSync(exe)
        ? 'disk'
        : 'gone'
  }
}
const real = () => d.daemon().list.filter((p) => !p.exe.endsWith('.AppImage'))
const see = (what, o = {}) => ({
  what,
  ...o,
  daemon: real().map((p) => {
    const a = place(p.pid)
    return {
      ...a,
      helperThere: fs.existsSync(
        a.exe.replace(/\/resources\/.*/, '/resources/bin/orca-terminal-host')
      )
    }
  }),
  host: d.daemon().hosts.map((p) => place(p.pid)),
  shells: d.pids(),
  tick: d.tick(),
  copies: k.copies()
})
const lines = () =>
  fs
    .readFileSync(`${d.OUT}/app-${d.app.n}.log`, 'utf8')
    .split('\n')
    .filter((l) => /appimage-copy|\[daemon\]/.test(l))
    .map((l) => l.slice(0, 240))
const squeeze = async () => {
  // Older than the 10 minutes for which pruning leaves every copy alone.
  sh(`find ${k.CACHE} -maxdepth 2 -exec touch -h -d '2 hours ago' {} + 2>/dev/null`, false)
  const o = []
  for (const p of real()) {
    const g = k.cg(p.pid),
      size = () => k.root(`awk '$1=="file"{print int($2/1e6)}' ${g}/memory.stat`).out,
      a = size()
    for (let i = 0; i < 6; i++) {
      k.root(`echo '300M swappiness=0' > ${g}/memory.reclaim`)
      await sleep(200)
    }
    k.dropCaches()
    o.push(`file MB ${a} -> ${size()}`)
  }
  await sleep(4000)
  return o
}
const close = async (r, what) => {
  await d.quit()
  await sleep(4000)
  const s = await squeeze()
  r.at.push(see(what, { s }))
}
const open = async (r, what) => {
  wrap()
  await d.start({ foreground: false })
  await sleep(12000)
  const o = see(what, { version: await d.api('window.api.updater.getVersion()'), said: lines() })
  try {
    await d.openProject.quick()
    await d.newTerminal()
    await d.run('echo back-$((40+2))')
    await d.see(/back-42/, 15000)
    o.works = true
  } catch (e) {
    o.works = String(e.message).slice(0, 160)
  }
  const a = d.tick()
  await sleep(1500)
  o.ticks = d.tick() - a
  r.at.push(o)
}
// The app dies while its unpack is held still (nice.sh): the lock and the half copy stay, the next app must clear them.
const cutUnpack = async () => {
  const SLOW = '/tmp/slow-unpack',
    unpack = () => d.procs().filter((p) => /--appimage-extract/.test(p.cmd)),
    lock = () =>
      sh(`ls -d ${k.CACHE}/.cli-registration.lock ${k.CACHE}/.cli-registration.lock/*`, false)
  fs.writeFileSync(SLOW, '')
  const open = d.start({ foreground: false }).catch(() => {})
  await d.until(
    'an unpack with its lock',
    () => unpack().length && /lock\/owner/.test(lock()),
    60000,
    20
  )
  await sleep(1500)
  const o = { during: lock(), unpacks: unpack().length, copies: k.copies().length }
  sh('pkill -9 -x orca-ide; pkill -9 -f -- --appimage-extract', false)
  await open
  d.stopDaemon()
  await sleep(1000)
  fs.rmSync(SLOW)
  Object.assign(o, { left: lock(), unpacksLeft: unpack().length, copiesLeft: k.copies().length })
  d.must(
    /lock\/owner/.test(o.left) && !o.unpacksLeft && !o.copiesLeft,
    `no cut unpack: ${JSON.stringify(o)}`
  )
  return o
}
const round = async (r) => {
  file = APPFILE
  fs.rmSync('/tmp/tick', { force: true })
  sh(`rm -rf ${d.HOME}/.cache ${d.UD} ${d.HOME}/moved`, false)
  fs.mkdirSync(`${d.HOME}/moved`, { recursive: true })
  d.profile()
  d.policy('node')
  put(OLD)
  wrap()
  if (r.nocopy) {
    fs.mkdirSync(`${d.HOME}/.cache/orca`, { recursive: true })
    fs.writeFileSync(k.CACHE, '')
  }
  if (r.cut) {
    r.cut = await cutUnpack()
  }
  const opened = Date.now()
  await d.start()
  await d.openProject.quick()
  if (!r.nocopy) {
    await d.until('the copy', () => k.copies().length > 0, 240000, 500)
    r.copyAfter = Date.now() - opened
  }
  await d.until('a prompt', async () => /\$/.test(await d.screen()), 90000, 50)
  await sleep(3000)
  r.before = see('before')
  const old = real()[0].pid
  if (r.harm === 'replaced') {
    put(NEW)
  } else if (r.harm === 'moved') {
    fs.renameSync(APPFILE, MOVED)
    file = MOVED
  } else {
    fs.rmSync(APPFILE)
  }
  r.harmed = true
  if (r.end === 'killed') {
    process.kill(old, 'SIGKILL')
    await sleep(3000)
  } else {
    r.restart = await d.api('window.api.pty.management.restart()')
  }
  await d.newTerminal().catch((e) => (r.respawn = String(e.message).slice(0, 200)))
  await d.until('a new daemon', () => real().some((p) => p.pid !== old), 60000)
  await k.five()
  await d.pick(0)
  await d.type('i=0; while :; do i=$((i+1)); echo "tick $i"; echo $i > /tmp/tick; sleep 0.2; done')
  await sleep(1500)
  r.at.push(see('after the harm', { said: lines() }))
  await close(r, 'closed')
  if (r.harm === 'deleted') {
    put(OLD)
  }
  await open(r, 'opened again')
  await close(r, 'closed again')
  put(NEW)
  await open(r, 'updated')
  await d.quit()
}
// TRIAL 1: one round. 2: one of each, and the one without a copy. 3: also one after an interrupted unpack.
const plan =
  TRIAL === '1'
    ? [{ harm: 'replaced', end: 'killed' }]
    : [
        ...Array.from({ length: TRIAL ? 1 : +ROUNDS }, () =>
          ['replaced', 'moved', 'deleted'].flatMap((harm) =>
            ['killed', 'button'].map((end) => ({ harm, end }))
          )
        ).flat(),
        { harm: 'replaced', end: 'killed', nocopy: true },
        ...(TRIAL === '3' ? [{ harm: 'replaced', end: 'killed', cut: true }] : [])
      ]
let broken = 0
for (let i = 0; i < plan.length && broken < 4; i++) {
  const r = { n: i + 1, ...plan[i], at: [] }
  try {
    await round(r)
  } catch (e) {
    r.error = String(e.message ?? e).slice(0, 400)
    await d.shot(`bad-${i + 1}-${broken}`).catch(() => {})
  }
  r.fatal = k.root("dmesg --time-format iso | grep -a 'fatal signal' | tail -2").out
  fs.appendFileSync(`${d.OUT}/rounds.jsonl`, `${JSON.stringify(r)}\n`)
  d.log(
    r.n,
    r.harm,
    r.end,
    r.error ?? 'done',
    r.at.map((a) => `${a.what}:${a.shells.split(' ').filter(Boolean).length}`).join(' ')
  )
  if (!r.harmed) {
    broken++
    i--
  }
  sh(`mkdir -p ${d.OUT}/logs-${r.n}; cp ${d.UD}/logs/daemon.log ${d.OUT}/logs-${r.n}/`, false)
  sh('pkill -9 -x orca-ide', false)
  d.stopDaemon()
  await sleep(2000)
}
process.exit(0)
