/* Diagnosis, no verdict: one app update after another with terminals open, until the time is up. FILES="A B" AppImages, PLAN=swap|oneway, COPY=ready|late|mix, NOCOPY=versions (0, 1, ..) that cannot unpack, SLOW="reads writes". */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import * as d from './drive.mjs'
import * as k from './kind.mjs'
const {
    FILES,
    PLAN,
    COPY,
    SLOW,
    APPFILE,
    MINUTES,
    NOCOPY = '',
    DROP,
    HOLD,
    PRESS,
    COLD,
    MODES = ''
  } = process.env,
  files = FILES.split(' '),
  kept = files.map((_, i) => `${d.HOME}/kept-${i}.AppImage`),
  end = Date.now() + +MINUTES * 60000,
  { sleep, type, sh } = d
let now = -1
// A file where the cache folder should be: that version then runs from its mount.
const without = (i) => NOCOPY.split(' ').includes(String(i))
const block = (on) => {
  const aside = `${d.HOME}/cache-aside`,
    isFile = fs.existsSync(k.CACHE) && fs.statSync(k.CACHE).isFile()
  if (on && !isFile) {
    fs.mkdirSync(`${d.HOME}/.cache/orca`, { recursive: true })
    if (fs.existsSync(k.CACHE)) {
      fs.renameSync(k.CACHE, aside)
    }
    fs.writeFileSync(k.CACHE, '')
  }
  if (!on && isFile) {
    fs.rmSync(k.CACHE)
    if (fs.existsSync(aside)) {
      fs.renameSync(aside, k.CACHE)
    }
  }
}
// Renames only, as the updater does: the file keeps its identity, so its copy stays valid.
const install = (i) => {
  if (now >= 0) {
    fs.renameSync(APPFILE, kept[now])
  }
  fs.renameSync(kept[i], APPFILE)
  now = i
  block(without(i))
}
const key = () => k.copies()
const copyOf = []
const DONE =
  /\[daemon\] (?:Live handover completed.*|Cross-protocol live handover .*|Keeping the running terminal daemon.*|Replaced idle daemon.*|Preserving daemon.*|STARTUP FAILED.*)/g
const text = (f) => {
  try {
    return fs.readFileSync(f, 'utf8')
  } catch {
    return ''
  }
}
const log = () => text(`${d.OUT}/app-${d.app.n}.log`)
// A lazy unmount leaves a path inside the lost root, such as /resources/bin/x.
const place = (pid) => {
  const exe = sh(`readlink /proc/${pid}/exe`, false),
    m = /^.*?\/\.mount_[^/]+/.exec(exe)
  const state = m
    ? text('/proc/self/mountinfo').includes(m[0])
      ? 'mount there'
      : 'MOUNT GONE'
    : fs.existsSync(exe)
      ? 'on disk'
      : 'FILE GONE'
  return `${exe.replace(d.HOME, '~')} [${state}]`
}
const who = () => {
  const x = d.daemon()
  return [
    ...x.list.map((p) => `${p.pid} ${place(p.pid)}`),
    ...x.hosts.map((p) => `host ${p.pid} ${place(p.pid)}`)
  ]
}
const fresh = async () => {
  d.stopDaemon()
  sh('rm -f /tmp/tick', false)
  await k.usable()
  await k.five()
  await d.pick(1)
  await type('while :; do date +%s.%N; sleep 0.03; done')
  await sleep(500)
  await d.pick(0)
  await type('i=0; while :; do i=$((i+1)); echo "tick $i"; echo $i > /tmp/tick; sleep 0.2; done')
  await sleep(1500)
}
d.profile()
d.policy('node')
for (const [i, f] of files.entries()) {
  fs.copyFileSync(f, kept[i])
  fs.chmodSync(kept[i], 0o755)
}
// One run per version, so that each has its copy.
for (const i of files.keys()) {
  if (without(i)) {
    continue
  }
  install(i)
  const had = key()
  await d.start()
  await d.until('the copy', () => key().length > had.length, 240000, 500)
  copyOf[i] = key().find((c) => !had.includes(c))
  await sleep(2000)
  await d.quit()
  d.stopDaemon()
}
install(0)
await fresh()
const slow = (on) => {
  if (!SLOW) {
    return
  }
  const disk = `/dev/${sh('lsblk -no PKNAME $(findmnt -no SOURCE /) | head -1')}`,
    [r, w] = SLOW.split(' '),
    u = `user@${process.getuid()}.service`
  const x = k.root(
    `systemctl set-property --runtime ${u} 'IOReadIOPSMax=${disk} ${on ? r : 'infinity'}' 'IOWriteBandwidthMax=${disk} ${on ? w : 'infinity'}'`
  )
  d.must(x.ok, x.err)
}
// Little memory for the helper's group, a bit at a time: what runs all the time stays, what was not used lately goes.
const press = async (o) => {
  for (const p of d.daemon().hosts) {
    const g = k.cg(p.pid),
      rss = () =>
        k.root(
          `awk '/^[0-9a-f]+-/{f=/orca-terminal-host/} /^Rss/&&f{s+=$2} END{print s+0}' /proc/${p.pid}/smaps`
        ).out
    const a = rss()
    for (let i = 0; i < 12; i++) {
      k.root(`echo '${PRESS}' > ${g}/memory.reclaim`)
      await sleep(400)
    }
    o.pressed = `program in memory ${a} -> ${rss()} KB, group ${k.root(`grep -E '^(file|anon) ' ${g}/memory.stat | tr '\n' ' '`).out}`
    o.hostAlive = fs.existsSync(`/proc/${p.pid}`)
  }
}
const cool = async (o) => {
  for (const p of d.daemon().hosts) {
    o.cold = k.root(`python3 -I ${d.HERE}/cold.py ${p.pid} ${COLD}`)
    await sleep(3000)
    o.hostAlive = fs.existsSync(`/proc/${p.pid}`)
  }
}
const held = new Set()
let chain = 0
let n = 0,
  bad = 0
while (Date.now() < end) {
  const r = { n: ++n },
    to = (now + 1) % files.length,
    late = COPY === 'late' || (COPY === 'mix' && n % 2 === 0)
  try {
    await d.quit()
    if (PRESS) {
      await press(r)
    }
    r.from = now
    // The last update of a chain takes the modes in turn: cold, kill (the helper ends once the export is done), none.
    r.mode = MODES
      ? to === files.length - 1
        ? MODES.split(' ')[chain++ % MODES.split(' ').length]
        : 'none'
      : COLD && 'cold'
    if (r.mode === 'cold' && !HOLD) {
      await cool(r)
    }
    install(to)
    r.to = to
    r.late = late
    if (late) {
      fs.rmSync(copyOf[to], { recursive: true, force: true })
    }
    r.was = who()
    if (HOLD) {
      for (const p of d.daemon().hosts.filter((h) => !held.has(h.pid))) {
        held.add(p.pid)
        const f = `${d.OUT}/hold-${p.pid}`
        r.held = sh(
          `setsid python3 -I ${d.HERE}/hold.py ${p.pid} > ${f} 2>&1 < /dev/null & sleep 1; cat ${f}`,
          false
        )
      }
    }
    if (COLD && HOLD) {
      await cool(r)
    }
    const shells = d.pids(),
      a = d.tick()
    if (SLOW || DROP) {
      k.dropCaches()
    }
    slow(true)
    const t = Date.now()
    if (r.mode === 'kill') {
      spawn(
        'python3',
        [
          '-I',
          `${d.HERE}/endhelper.py`,
          `${d.UD}/logs/daemon.log`,
          ...d.daemon().hosts.map((p) => String(p.pid))
        ],
        { stdio: ['ignore', fs.openSync(`${d.OUT}/kill-${n}`, 'w'), 'inherit'] }
      )
    }
    await d.start({ foreground: false })
    await d.until('a decision', () => log().match(DONE)?.length, 90000, 50)
    r.ms = Date.now() - t
    r.at = new Date(t).toISOString()
    await sleep(1500)
    r.said = log().match(DONE)
    await sleep(1000)
    r.is = who()
    r.same = d.pids().startsWith(shells) || d.pids() === shells
    r.ticks = d.tick() - a
    r.fatal = k.root(
      "dmesg --time-format iso | grep -a 'fatal signal' | tail -3; ls /tmp/cores"
    ).out
    r.ok =
      r.said.some((l) => /ompleted/.test(l)) &&
      !r.said.some((l) => /Keeping|skipped|FAILED/.test(l))
    if (!r.ok) {
      bad++
      const at = `${d.OUT}/bad-${n}`
      await sleep(25000)
      r.later = who()
      r.shells = [shells, d.pids()]
      fs.mkdirSync(at)
      fs.copyFileSync(`${d.OUT}/app-${d.app.n}.log`, `${at}/app.log`)
      sh(
        `cp -r ${d.UD}/logs ${at}/; ls -la ${d.UD}/daemon > ${at}/daemon-dir.txt; cat ${d.UD}/daemon/pty-host-v2.owner >> ${at}/daemon-dir.txt; ls -la /tmp/cores >> ${at}/daemon-dir.txt`,
        false
      )
      fs.writeFileSync(
        `${at}/journal.txt`,
        k.root(
          'journalctl --since -3min --no-pager | tail -400; dmesg --time-format iso | tail -80'
        ).out
      )
      await d.shot(`bad-${n}`)
    }
    slow(false)
    if (!without(to)) {
      await d.until('the copy', () => key().includes(copyOf[to]), 240000, 500)
    }
  } catch (e) {
    r.error = String(e.message ?? e).slice(0, 400)
    bad++
  }
  slow(false)
  d.log(r)
  fs.appendFileSync(`${d.OUT}/moves.jsonl`, `${JSON.stringify(r)}\n`)
  if (!process.env.KEEP && r.ok) {
    fs.rmSync(`${d.OUT}/app-${d.app.n}.log`, { force: true })
  }
  if (r.error || !r.ok || !r.same || (PLAN === 'oneway' && now === files.length - 1)) {
    try {
      await d.quit().catch(() => {})
      if (PLAN === 'oneway') {
        install(0)
      }
      await fresh()
    } catch (e) {
      d.log('no fresh start', e.message)
      sh(`pkill -9 -f ${d.UD}`, false)
      await sleep(3000)
      if (bad > 25) {
        break
      }
      await fresh()
    }
  }
}
d.log({ moves: n, bad })
await d.quit().catch(() => {})
d.stopDaemon()
process.exit(0)
