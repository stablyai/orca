/* Diagnosis, no verdict: where a daemon of FILES[0] runs when it cannot use the copy, and whether it and its terminals outlive the app, lost memory and an update to FILES[1]. CASES="a b". */
import fs from 'node:fs'
import * as d from './drive.mjs'
import * as k from './kind.mjs'
const { FILES, APPFILE, CASES, ROUNDS = '3' } = process.env,
  { sleep, sh } = d
const kept = FILES.split(' ').map((f, i) => {
  const to = `${d.HOME}/kept-${i}.AppImage`
  fs.copyFileSync(f, to)
  fs.chmodSync(to, 0o755)
  return to
})
const put = (i) => {
  fs.copyFileSync(kept[i], `${APPFILE}.new`)
  fs.chmodSync(`${APPFILE}.new`, 0o755)
  fs.renameSync(`${APPFILE}.new`, APPFILE)
}
const info = () => fs.readFileSync('/proc/self/mountinfo', 'utf8')
const place = (pid) => {
  const exe = sh(`readlink /proc/${pid}/exe`, false),
    m = /^.*?\/\.mount_[^/]+/.exec(exe)
  return `${pid} ${exe.replace(d.HOME, '~')} [${m ? (info().includes(m[0]) ? 'mount there' : 'MOUNT GONE') : fs.existsSync(exe) ? 'on disk' : 'FILE GONE'}]`
}
// The entry names the real daemon; an AppImage also keeps its file server under the same name.
const real = () => d.daemon().list.filter((p) => !p.exe.endsWith('.AppImage'))
const see = (o = {}) => ({
  ...o,
  t: new Date().toISOString(),
  daemon: d.daemon().list.map((p) => place(p.pid)),
  host: d.daemon().hosts.map((p) => place(p.pid)),
  shells: d.pids(),
  tick: d.tick()
})
const fatal = () => k.root("dmesg --time-format iso | grep -a 'fatal signal' | tail -4").out
const noBlock = () => {
  k.root(`umount ${d.HOME}/.cache ${d.HOME}/.config 2>/dev/null; true`)
  if (fs.existsSync(k.CACHE) && fs.statSync(k.CACHE).isFile()) {
    fs.rmSync(k.CACHE)
  }
}
const block = () => {
  fs.rmSync(k.CACHE, { recursive: true, force: true })
  fs.mkdirSync(`${d.HOME}/.cache/orca`, { recursive: true })
  fs.writeFileSync(k.CACHE, '')
}
// Everything file-backed that the kernel can take back from the daemon's group.
const squeeze = async () => {
  const o = []
  for (const p of real()) {
    const g = k.cg(p.pid),
      file = () => k.root(`awk '$1=="file"{print int($2/1e6)}' ${g}/memory.stat`).out,
      a = file()
    for (let i = 0; i < 6; i++) {
      k.root(`echo '300M swappiness=0' > ${g}/memory.reclaim`)
      await sleep(200)
    }
    k.dropCaches()
    o.push(`group file MB ${a} -> ${file()}`)
  }
  await sleep(4000)
  return o
}
const noexec = (dir) => {
  fs.mkdirSync(dir, { recursive: true })
  const r = k.root(`mount -t tmpfs -o noexec,uid=$(stat -c %u ${d.HOME}),mode=700,size=3g t ${dir}`)
  d.must(r.ok, r.err)
}
const lines = () =>
  fs
    .readFileSync(`${d.OUT}/app-${d.app.n}.log`, 'utf8')
    .split('\n')
    .filter((l) => /appimage-copy|\[daemon\]|terminal-host/.test(l))
    .map((l) => l.slice(0, 260))
const ticker = async () => {
  await d.pick(0)
  await d.type('i=0; while :; do i=$((i+1)); echo "tick $i"; echo $i > /tmp/tick; sleep 0.2; done')
  await sleep(1500)
}
const begin = async (name) => {
  noBlock()
  fs.rmSync('/tmp/tick', { force: true })
  sh(`rm -rf ${d.HOME}/.cache ${d.UD}`, false)
  process.env.LAB_ENV = name === 'extracted' ? '{"APPIMAGE_EXTRACT_AND_RUN":"1"}' : ''
  if (name === 'noexec-all') {
    noexec(`${d.HOME}/.config`)
  }
  d.profile()
  d.policy('node')
  put(0)
  if (name.startsWith('noexec')) {
    noexec(`${d.HOME}/.cache`)
  } else if (name !== 'copy') {
    block()
  }
  if (name === 'copy') {
    await d.start()
    await d.openProject.quick()
    await d.until('the copy', () => k.copies().length > 0, 240000, 500)
    await sleep(3000)
    await d.quit()
    d.stopDaemon()
  }
  await k.usable()
}
const again = async (r, what, i) => {
  if (i !== undefined) {
    put(i)
  }
  await d.start({ foreground: false })
  await sleep(12000)
  const o = see({ what, said: lines() })
  try {
    await d.openProject.quick()
    await d.newTerminal()
    o.newTerminal = await d.run('echo hi')
  } catch (e) {
    o.newTerminal = `NO: ${String(e.message).slice(0, 160)}`
  }
  o.fatal = fatal()
  r.at.push(o)
}
const wait = async (r, what) => {
  await d.quit()
  await sleep(5000)
  r.at.push(see({ what: `${what}, app closed` }))
  const s = await squeeze()
  r.at.push(see({ what: `${what}, memory taken`, s, fatal: fatal() }))
}
for (let n = 1; n <= +ROUNDS; n++) {
  for (const name of CASES.split(' ')) {
    const r = { n, name, at: [] }
    try {
      await begin(name)
      if (name === 'window' || name === 'killed-own') {
        // Another tool puts a new file there while the app is open; then the daemon ends.
        if (name === 'window') {
          put(1)
        }
        const old = real()[0].pid
        process.kill(old, 'SIGKILL')
        await sleep(3000)
        await d.newTerminal().catch((e) => (r.respawn = String(e.message).slice(0, 200)))
        await d.until('a new daemon', () => real().some((p) => p.pid !== old), 60000)
      }
      await k.five()
      await ticker()
      r.at.push(see({ what: 'open', said: lines() }))
      if (name === 'server') {
        // The own mount's file server ends, as when the kernel needs memory.
        for (const p of d.daemon().list.filter((x) => x.exe.endsWith('.AppImage'))) {
          process.kill(p.pid, 'SIGKILL')
        }
        await sleep(3000)
        r.at.push(see({ what: 'file server killed', s: await squeeze() }))
        await d.newTerminal().catch((e) => (r.respawn = String(e.message).slice(0, 200)))
        await sleep(15000)
        r.at.push(see({ what: 'after that', said: lines(), fatal: fatal() }))
      }
      await wait(r, 'first')
      await again(r, 'same version again', name === 'window' ? 1 : undefined)
      await wait(r, 'second')
      await again(r, 'after the update', 1)
    } catch (e) {
      r.error = String(e.message ?? e).slice(0, 400)
      await d.shot(`bad-${name}-${n}`)
    }
    r.exits = sh(
      `grep -hE '"event":"(session-exited|daemon-[a-z-]*exit|handover)' ${d.UD}/logs/daemon.log | tail -8`,
      false
    ).slice(0, 2500)
    fs.appendFileSync(`${d.OUT}/mounts.jsonl`, `${JSON.stringify(r)}\n`)
    d.log(name, n, r.error ?? 'done')
    sh(`cp -r ${d.UD}/logs ${d.OUT}/logs-${name}-${n}`, false)
    sh(`pkill -9 -x orca-ide`, false)
    d.stopDaemon()
    await sleep(2000)
  }
}
noBlock()
process.exit(0)
