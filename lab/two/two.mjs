/* oxlint-disable -- throwaway lab driver: one terminal, two viewers (rule.txt) */
import { fork, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { hostUp, sshWorks, hostState, hx, until, must, sleep, log, serveRelease, OUT, HOSTPORT } from '../ui/lib.mjs'
const { SECOND, SERVER, ARM, LABHOME } = process.env, SIZE = JSON.parse(process.env.SIZE)
const ALONE = SECOND === 'none'
const PAIR = process.env.PAIR ? JSON.parse(process.env.PAIR) : { appVersion: process.env.VERSION, file: 'orcad-server.js', sha: createHash('sha256').update(fs.readFileSync(path.join(process.env.TEMPLATE, 'orcad-server.js'))).digest('hex') }
const R = { arm: ARM, second: SECOND, server: SERVER, pair: PAIR, setup: {}, rounds: [], done: false }
const save = () => fs.writeFileSync(`${OUT}/results.json`, JSON.stringify(R, null, 1))
function worker(name, file, env) {
  const c = fork(fileURLToPath(new URL(file, import.meta.url)), [], { env: { ...process.env, ...env }, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] })
  let n = 0, ready
  const wait = new Map(), up = new Promise((r) => (ready = r))
  c.on('message', (m) => { if (m.ready) return ready(); const w = wait.get(m.id); wait.delete(m.id); m.error ? w[1](new Error(`${name} ${w[2]}: ${m.error}`)) : w[0](m.result) })
  c.on('exit', (x) => { for (const w of wait.values()) w[1](new Error(`${name} went away (${x})`)) })
  const ask = async (op, ...args) => { await up; return new Promise((ok, no) => { wait.set(++n, [ok, no, op]); c.send({ id: n, op, args }) }) }
  return new Proxy({ name, child: c }, { get: (o, k) => (k in o ? o[k] : k === 'then' ? undefined : (...a) => ask(k, ...a)) })
}
const desktop = (name, display, home = name) => {
  const h = `${LABHOME}-${home}`, o = `${OUT}/${home}`
  fs.mkdirSync(`${h}/run`, { recursive: true, mode: 0o700 }); fs.mkdirSync(o, { recursive: true })
  for (const f of ['key', 'key.pub']) fs.copyFileSync(`${LABHOME}/${f}`, `${h}/${f}`)
  fs.chmodSync(`${h}/key`, 0o600)
  const w = worker(name, './viewer.mjs', { LABHOME: h, OUT: o, DISPLAY: display })
  return Object.assign(w, { kind: 'window', seen: (t, ms) => w.see(t, ms) })
}
/** The same check as the window's own: every row above the marker is the next number. */
function judge(rows, id) {
  const mark = `done-${id}-42`, end = rows.lastIndexOf(mark), r = { rows: end, repeats: 0, missing: 0, changed: 0, first: [] }
  const odd = (k, i) => { r[k]++; if (r.first.length < 6) r.first.push([k, i, rows.slice(Math.max(0, i - 2), i + 3)]) }
  if (end < 0) return { ...r, changed: 1 }
  if (rows[end - 1] !== '1000000') odd(+rows[end - 1] < 1000000 ? 'missing' : 'changed', end)
  let top = end - 1
  for (let i = end - 1; i > 0; i--) {
    if (/-42$|^\S+:.*\$ /.test(rows[i - 1]) || rows[i] === '1') break
    if (rows[i] === '995501' || rows[i] === '997001') { if (/^\d+$/.test(rows[i - 1]) && +rows[i - 1] > +rows[i]) odd('repeats', i); if (!/^\d+$/.test(rows[i - 1])) break }
    const a = rows[i - 1], c = rows[i]; top = i - 1
    if (!/^\d+$/.test(a)) odd('changed', i - 1)
    else if (/^\d+$/.test(c) && +c !== +a + 1) odd(+c <= +a ? 'repeats' : 'missing', i)
  }
  const after = rows.slice(end + 1).filter(Boolean)
  if (after.length > 1) odd(after.some((x) => /^\d+$/.test(x) || x.includes('done-')) ? 'repeats' : 'changed', end + 1)
  if (rows.filter((x) => x === mark).length > 1) odd('repeats', end)
  return { ...r, top }
}
function phoneViewer() {
  const w = worker('phone', './phone.cjs', {})
  return Object.assign(w, {
    kind: 'phone',
    seen: async (t, ms) => { await until(`${t} on the phone`, () => w.has(t), ms, 200); return true },
    read: async (id) => {
      const { bad, ...c } = await w.pos()
      return { ...c, bad, lines: judge(await w.rows(), id), gaps: 0, pictures: c.snapshots + c.scrollbacks + c.resized, losses: Array(c.snapshots).fill(['picture']) }
    }
  })
}
const flood = { paced: 'python3 /usr/local/bin/pace.py 1', slow: 'python3 /usr/local/bin/pace.py 0.35', natural: 'seq 1 1000000', steady: 'python3 /usr/local/bin/pace.py steady 997001', long: 'python3 /usr/local/bin/pace.py steady 995501', repeats: 'seq 1 999500; seq 999490 1000000', missing: 'seq 1 999500; seq 999510 1000000' }
const faults = (r) => r.lines.repeats + r.lines.missing + r.lines.changed + (r.nearRepeats ?? 0) + (r.nearMissing ?? 0) + (r.nearEvicted ?? 0) + (r.nearBehind ?? 0) + (r.textRepeats ?? 0) + (r.textMissing ?? 0) + (r.textChanged ?? 0)
let a, b, late = null, count = 0
// A slower host needs a longer stall for the same amount of missed output (rule.txt, part 2).
const STRETCH = +(process.env.STRETCH ?? 1)
async function round(kind, output, { victim = null, act = null, cutsBoth = false, by = null } = {}) {
  const n = ++count, id = `r${n}x${Date.now().toString(36)}`, typist = by ?? (ALONE || n % 2 || b.kind === 'phone' ? a : b)
  const r = { n, kind, victim, typist: typist.name, id, viewers: {} }
  const vs = ALONE ? [a] : [a, b]
  try {
    // A person who types on the phone opens the terminal there; that gives the phone the terminal's size.
    if (by?.kind === 'phone') { await by.close(); await by.open(); await by.subscribe(); await sleep(1500) }
    for (const v of vs) if (v !== late) await v.start()
    const t = Date.now()
    await typist.type(`${flood[output]}; echo done-${id}-$((40+2))`)
    r.typedMs = Date.now() - t
    if (act) await act(r, (ms) => sleep(Math.max(0, t + r.typedMs + ms - Date.now())))
    await Promise.all(vs.map((v) => v.seen(`done-${id}-42`, output === 'slow' ? 45000 : output === 'steady' ? 60000 : output === 'long' ? 90000 : 33000 + 7000 * (STRETCH - 1)).then(() => (r[`${v.name}ShownMs`] = Date.now() - t), async (e) => { r[`${v.name}NotShown`] = e.message.slice(0, 200) })))
    await sleep(700)
    for (const v of vs) {
      if (v.kind === 'window') await v.meter()
      const s = (r.viewers[v.name] = await v.read(id))
      s.faults = faults(s)
      if (/away|first connect/.test(kind) && v.kind === 'window') { const l = await v.log(), i = l.findIndex((e) => e[1] === 'picture'); s.joint = i < 0 ? null : l.slice(i, i + 6) }
      s.lost = (s.losses?.length ?? 0) + (s.gaps > 0 ? s.gaps : 0)
      const odd = s.faults || r[`${v.name}NotShown`] || (victim && victim !== v.name && (s.pictures || s.gaps || s.lost))
      if (odd) { fs.writeFileSync(`${OUT}/odd-${n}-${v.name}.json`, JSON.stringify({ r, log: await v.log().catch(String), rows: v.kind === 'phone' ? (await v.rows()).slice(-400) : null })); if (v.kind === 'window') await v.shot(`odd-${n}`) }
    }
    // The terminal still takes a command from the other viewer, and both show it.
    const w = `ok-${id}`
    await (typist === a && b?.kind === 'window' ? b : a).type(`echo ${w}-$((40+2))`)
    r.after = (await Promise.all(vs.map((v) => v.seen(`${w}-42`, 15000).catch(() => false)))).every(Boolean)
  } catch (e) { r.error = String(e.message ?? e).slice(0, 600) }
  R.rounds.push(r); save()
  const s = (v) => { const x = r.viewers[v.name]; return x ? `${v.name}: faults ${x.faults} lost ${x.lost} pictures ${x.pictures} gaps ${x.gaps} pause ${x.pause}` : `${v.name}: nothing read` }
  log(`round ${n} ${kind} ${victim ?? '-'} | ${vs.map(s).join(' | ')} | after ${r.after} ${r.error ?? ''} ${vs.map((v) => r[`${v.name}NotShown`] ?? '').join(' ')}`)
  if (cutsBoth) r.cutsBoth = true
  return r
}
const standStill = (v, over) => (r, at) => (async () => {
  await at(over ? 3600 * STRETCH : 1500)
  if (v.kind === 'window') { await v.stand(4000 * STRETCH); await sleep(4000 * STRETCH) } else { await v.stand(true); await sleep(4000); await v.stand(false) }
})()
const resizeTwice = (v) => async (r, at) => {
  // The terminal's real size on the host, before, between and after.
  const real = () => hx('h1', `stty -F $(ls /dev/pts/[0-9]* | head -1) size`, { ok: false })
  r.sizes = [real()]
  await at(1500)
  v.kind === 'window' ? await v.size(1200, 760) : await v.size(40, 30)
  await sleep(1200); r.sizes.push(real()); await sleep(800)
  v.kind === 'window' ? await v.size(1600, 1000) : await v.size(48, 40)
  await sleep(1200); r.sizes.push(real())
}
const leave = (v, after = 1500) => async (r, at) => {
  await at(after)
  const t = Date.now()
  await v.disconnect(); r.awayMs = [Date.now() - t]
  await sleep(1000)
  await v.back(r)
  r.awayMs.push(Date.now() - t)
}
/** A viewer that has never seen this host: a new desktop profile, or a phone that is paired anew. */
async function firstConnect(quiet) {
  const i = R.rounds.filter((r) => r.kind.startsWith('first connect')).length, old = b, r0 = {}
  if (old.kind === 'window') await old.quit()
  else await old.close()
  old.child.kill('SIGKILL')
  await sleep(1500)
  if (old.kind === 'window') {
    b = desktop('second', ':98', `fresh${i}`)
    must((await b.launch(SERVER === 'bun')) === PAIR.appVersion, 'the fresh app has another version')
    await b.addHost()
    b.arrive = async () => { r0.connect = await b.connect(); r0.open = await b.open(); await b.meter(); await b.start() }
  } else {
    b = phoneViewer()
    b.arrive = async () => { await b.start(); const o = await a.offer(); await b.pair(o.pairingUrl, `runtime:${encodeURIComponent(R.setup.connect.env)}`); r0.phone = await b.subscribe((await b.list())[0].handle) }
  }
  if (quiet) { await b.arrive(); await round('first connect, quiet', 'natural', { victim: b.name, by: a }) }
  else {
    late = b
    await round('first connect, while it runs', 'long', { victim: b.name, by: a, act: async (r, at) => { await at(3000); await b.arrive(); Object.assign(r, r0) } })
    late = null
  }
}
const release = await serveRelease()
let ok = false
try {
  if (!HOSTPORT) hostUp('h1')
  await until('ssh', () => sshWorks('h1'), 30000)
  if (!HOSTPORT) execFileSync('docker', ['cp', new URL('./pace.py', import.meta.url).pathname, 'h1:/usr/local/bin/pace.py'])
  const bun = SERVER === 'bun', S = R.setup
  a = desktop('first', ':99')
  S.version = await a.launch(bun); must(S.version === PAIR.appVersion, `the app is ${S.version}`)
  await a.addHost(); S.connect = await a.connect()
  for (let i = 0; bun && i < 4 && hostState('h1').server !== 'bun'; i++) { await sleep(20000); await a.disconnect(); S.connect = await a.connect(); await sleep(3000) }
  const proof = () => {
    const s = hostState('h1'), run = s.procs.find((x) => x.pid === s.serverPid), slot = `${run?.exe} ${run?.cmd}`.match(/\.orca-remote\/(orcad-[^/ ]+)/)?.[1]
    const o = { server: s.server, daemon: s.daemon, pid: s.serverPid, slot, sha: hx('h1', `sha256sum < ~/.orca-remote/${slot}/${PAIR.file}`).slice(0, 64) }
    must(o.server === SERVER && o.sha === PAIR.sha, `the wrong server: ${JSON.stringify(o)}`)
    return o
  }
  S.host = proof()
  S.open = await a.open(); S.meter = await a.meter()
  if (SECOND === 'window') {
    b = desktop('second', ':98')
    must((await b.launch(bun)) === PAIR.appVersion, 'the second app has another version')
    await b.addHost(); S.connect2 = await b.connect(); S.open2 = await b.open(); await b.meter()
    for (const v of [a, b]) v.back = async () => { await v.connect(); await v.open(); await v.meter() }
  } else if (!ALONE) {
    b = phoneViewer()
    const o = await a.offer(); must(o.available, `no offer: ${JSON.stringify(o).slice(0, 200)}`)
    S.scope = await b.pair(o.pairingUrl, `runtime:${encodeURIComponent(S.connect.env)}`)
    S.terminals = (await b.list()).map((t) => ({ handle: t.handle, title: t.title, connected: t.connected }))
    must(S.terminals.length === 1, `${S.terminals.length} terminals`)
    S.phone = await b.subscribe(S.terminals[0].handle)
    b.disconnect = () => b.close(); b.back = async (r) => { await b.open(); r.phoneBack = await b.subscribe() }
    a.back = async (r) => {
      await a.connect(); await a.open(); await a.meter()
      // The phone page subscribes again when its stream ended.
      if (!(await b.pos()).live) { r.phoneCut = true; await b.close(); await until('the phone again', async () => { await b.open(); r.phoneBack = await b.subscribe(); return true }, 60000, 2000) }
    }
  }
  if (!ALONE) {
  const tty = `t${Date.now().toString(36)}`
  await a.type(`echo ${tty}-$$-$(tty | tr / _)-$((40+2))`)
  S.same = [await a.seen(`${tty}.*-42`, 15000)]
  if (b.kind === 'window') { await b.see(`${tty}-\\d+-_dev_pts_\\d+-42`, 15000); S.same.push((await b.screen()).match(new RegExp(`${tty}-\\d+-_dev_pts_\\d+-42`))[0], (await a.screen()).match(new RegExp(`${tty}-\\d+-_dev_pts_\\d+-42`))[0]) }
  else S.same.push(await until('the same shell on the phone', async () => (await b.rows()).find((x) => x.startsWith(`${tty}-`)), 15000), (await a.screen()).match(new RegExp(`${tty}-\\d+-_dev_pts_\\d+-42`))[0])
  must(S.same[1] === S.same[2], `other shells: ${S.same}`)
  }
  save()
  for (const k of ['repeats', 'missing']) { const r = await round(`self-test ${k}`, k); for (const v of [a, b].filter(Boolean)) must(r.viewers[v.name]?.lines[k] === 1, `the ${k} check on ${v.name}: ${JSON.stringify(r).slice(0, 500)}`) }
  for (let i = 0; i < SIZE.control; i++) await round('nobody disturbed', 'paced')
  for (const v of [a, b].filter(Boolean)) for (let i = 0; i < SIZE.still; i++) await round(i % 2 ? 'stands still over the end' : 'stands still', 'paced', { victim: v.name, act: standStill(v, i % 2) })
  for (let i = 0; i < SIZE.natural; i++) await round('natural', 'natural')
  for (const v of [a, b].filter(Boolean)) for (let i = 0; i < SIZE.resize; i++) await round('resized', 'paced', { victim: v.name, by: v, act: resizeTwice(v) })
  for (const v of [b, a].filter(Boolean)) for (let i = 0; i < SIZE.leave; i++) await round('away and back', 'slow', { victim: v.name, act: leave(v), cutsBoth: v === a && b.kind === 'phone' })
  for (const v of ALONE ? [] : [b, a]) for (let i = 0; i < (SIZE.steady ?? 0); i++) await round('away and back, steady', 'steady', { victim: v.name, act: leave(v, 8000), cutsBoth: v === a && b.kind === 'phone' })
  for (let i = 0; i < (SIZE.fresh ?? 0); i++) await firstConnect(false)
  for (let i = 0; i < (SIZE.quiet ?? 0); i++) await firstConnect(true)
  S.hostAfter = proof(); must(S.hostAfter.pid === S.host.pid, 'the server is another process')
  R.done = ok = true
} catch (e) { R.fatal = String(e.stack ?? e).slice(0, 1500); log('FATAL', R.fatal); for (const v of [a, b]) if (v?.kind === 'window') await Promise.race([v.shot('fatal').catch(() => {}), sleep(12000)]) }
save()
for (const v of [a, b]) if (v?.kind === 'window') await Promise.race([v.quit().catch((e) => log('quit', e.message)), sleep(30000)])
for (const v of [a, b]) v?.child.kill('SIGKILL')
release.close(); release.closeAllConnections()
process.exit(ok ? 0 : 1)
