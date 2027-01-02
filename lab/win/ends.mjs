// LAB ONLY. node ends.mjs nodefile|reopen. nodefile: real installers of the Node run-file branch. reopen: the fix build moves a running Node daemon to Bun; what happens to its terminals.
import { spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import * as L from './lib.mjs'
const { say, check, need, sleep, until, j, Orca, newProfile, APP, EXE } = L
const OUT = 'C:\\wd3\\out', rows = []; fs.mkdirSync(OUT, { recursive: true })
const keep = (v) => { rows.push(v); fs.writeFileSync(join(OUT, 'ends.json'), JSON.stringify(rows)); say('RESULT', j(v, 5000)) }
const runs = (o) => { const d = join(o.ud, 'daemon'); return fs.existsSync(d) ? fs.readdirSync(d).filter((f) => /daemon-run-/.test(f)) : [] }
const run = (o) => JSON.parse(fs.readFileSync(join(o.ud, 'daemon', runs(o)[0]), 'utf8'))
const said = (o) => o.log.split('\n').filter((l) => /\[daemon\]/.test(l)).slice(-8)
const fresh = (setup) => { const r = L.install(setup); need(r.exit === 0, j(r)); return L.appVersion() }
const shells = (o) => o.family().filter((p) => /^(cmd|powershell|pwsh)\.exe$/i.test(p.name)).map((p) => `${p.pid}:${p.name}:${p.born}`).toSorted()
const end = async (o) => { if (o.main && L.alive(o.main)) await o.quit().catch(() => {}); await o.stopDaemons().catch((e) => say(e.message)); o.destroy(); await sleep(1000) }
const A = process.env.SETUP, B = process.env.SETUP_B
const three = async (o) => [await o.create('cmd.exe', 120000), await o.create('cmd.exe'), await o.create('powershell.exe', 120000)]

const nodefile = async () => {
  const vA = fresh(A)
  const o1 = new Orca(newProfile('node'))
  await check('run file in the real app, and a clean stop', async () => {
    await o1.open(); await three(o1); const d = o1.daemon(); need(d.kind === 'node', j(d))
    await until('sign-in id', () => run(o1).windowsLogonId, 20000)
    const v = { files: runs(o1), pidRight: run(o1).pid === d.pid, sign: run(o1).windowsLogonId === /S-1-5-5-\d+-\d+/.exec(spawnSync(join(process.env.SystemRoot, 'System32', 'whoami.exe'), ['/logonid'], { encoding: 'utf8' }).stdout)?.[0], boot: !!run(o1).bootId }
    await o1.quit(); v.afterQuit = runs(o1).length; await o1.stopDaemons(); v.afterStop = runs(o1); keep({ name: 'clean stop', ...v })
    need(v.pidRight && v.sign && v.boot && v.afterQuit === 1 && !v.afterStop.length && /^node-daemon-run-/.test(v.files[0]), 'not good')
  })
  await end(o1)
  const o2 = new Orca(newProfile('node'))
  await check('crash while the app is closed', async () => {
    await o2.open(); await o2.create('cmd.exe', 120000); const d = o2.daemon(); await until('sign-in id', () => run(o2).windowsLogonId, 20000); await o2.quit()
    L.kill(d.pid); await until('gone', () => !L.alive(d.pid)); await sleep(1000); const left = runs(o2), hosts = o2.hosts().length
    o2.log = ''; await o2.open(); await o2.create('cmd.exe', 120000); await sleep(1500); const v = { left, hostsAfterCrash: hosts, said: said(o2), now: runs(o2), kind: o2.daemon().kind }; keep({ name: 'crash', ...v })
    need(left.length === 1 && v.said.some((l) => l.includes(`last Node terminal daemon crashed (pid ${d.pid})`)) && v.now.length === 1 && v.now[0] !== left[0] && v.kind === 'node', 'not good')
  })
  await end(o2)
  for (const open of [false, true]) {
    fresh(A); const o = new Orca(newProfile('node')), name = open ? 'update, app left open' : 'update'
    await check(name, async () => {
      await o.open(); const ts = await three(o), d = o.daemon(), before = shells(o), file = runs(o)
      if (!open) await o.quit()
      const i = L.install(B, ['--updated', '/S']), alive = L.alive(d.pid)
      if (open) { o.app?.close().catch(() => {}); o.app = null; await until('the app is gone', () => !L.alive(o.main), 30000).catch(() => {}) }
      o.log = ''; await o.open(); const same = []; for (const t of ts) same.push(!!(await o.find(t).catch(() => null)))
      const a = o.daemon(), v = { name, from: vA, install: i, daemonAlive: alive, same, shellsBefore: before, shellsAfter: shells(o), after: { kind: a.kind, version: a.version, live: a.live, samePid: a.pid === d.pid }, fileBefore: file, fileAfter: runs(o), said: said(o) }
      keep(v); need(i.exit === 0 && alive && same.every(Boolean) && before.every((s) => v.shellsAfter.includes(s)) && v.fileAfter.length === 1 && !v.said.some((l) => /crashed/.test(l)), 'not good')
    })
    await end(o)
  }
  fresh(A); const o = new Orca(newProfile('node'))
  await check('uninstall', async () => {
    await o.open(); await three(o); const d = o.daemon(); await o.quit()
    // The uninstaller knows only the real folder of the profile, so marked files of both kinds stand there.
    const real = ['Orca', 'orca'].map((n) => join(process.env.APPDATA, n, 'daemon')); const made = real.flatMap((r) => { fs.mkdirSync(r, { recursive: true }); return ['bun', 'node'].map((k) => { const f = join(r, `${k}-daemon-run-lab.json`); fs.writeFileSync(f, '{}'); return f }) })
    const u = fs.readdirSync(APP).find((f) => /^uninstall.*\.exe$/i.test(f)), code = spawnSync(join(APP, u), ['/S'], { encoding: 'utf8', timeout: 300000 }).status
    await until('gone', () => !fs.existsSync(EXE) && !L.alive(d.pid), 90000, 500).catch(() => {}); await sleep(5000)
    const v = { code, exe: fs.existsSync(EXE), daemon: L.alive(d.pid), filesLeft: made.filter((f) => fs.existsSync(f)) }; keep({ name: 'uninstall', ...v }); need(!v.exe && !v.daemon && !v.filesLeft.length, 'not good')
  })
  await end(o)
}

const dir = (o) => join(process.env.LOCALAPPDATA, 'Orca', 'daemon-host-profiles', createHash('sha256').update(resolve(o.ud).toLowerCase()).digest('hex').slice(0, 16), L.appVersion(), 'bun-aot')
const WORK = join(import.meta.dirname, 'work.mjs')
const tail = (o, h, x = {}) => o.rpc('terminal.read', { terminal: h, limit: 2000, ...x }).then((r) => r.terminal.tail, () => [])
const numbers = (lines, w) => lines.map((l) => new RegExp(`^${w} (\\d+) \\.`).exec(l.trim())?.[1]).filter(Boolean).map(Number)
/** Gaps and repeats in a run of numbered lines. */
const broken = (ns) => ns.slice(1).flatMap((v, i) => (v === ns[i] + 1 ? [] : [[ns[i], v]]))
const setup = async (o) => {
  const t = { hist: await o.create('cmd.exe', 120000), slow: await o.create('cmd.exe'), fast: await o.create('cmd.exe'), full: await o.create('cmd.exe'), half: await o.create('powershell.exe', 120000) }
  await t.hist.send('for /L %k in (1,1,300) do @echo HIST %k .'); await t.hist.answers()
  for (const k of ['slow', 'fast', 'full']) await t[k].send(`node "${WORK}" ${k} "${join(o.ud, k + '.json')}"`)
  for (const k of ['slow', 'fast', 'full']) await until(`${k} runs`, () => fs.existsSync(join(o.ud, k + '.json')), 30000)
  await t.half.send('echo ("HAL" + "F', false); return t
}
const log = (o, k) => JSON.parse(fs.readFileSync(join(o.ud, k + '.json'), 'utf8'))
const after = async (o, t, v) => {
  const by = {}; let listed = -1
  await until('the terminals answer', async () => {
    // Asked again each time: they come back one after the other, and a handle can change until then.
    const all = (await o.rpc('terminal.list', {})).terminals.map((x) => x.handle); if (listed < 0) v.listedAtFirst = listed = all.length; for (const k of Object.keys(by)) if (!all.includes(by[k])) delete by[k]
    for (const h of all) { const s = (await tail(o, h)).join('\n'), sc = (await tail(o, h, { screen: true })).join('\n'); for (const [k, re] of [['hist', /HIST 300 \./], ['slow', /SLOW \d+ \./], ['fast', /FAST \d+ \./], ['full', /FULLTOP/], ['half', /"HAL"/]]) if (re.test(k === 'full' ? sc : s)) by[k] = h }
    return ['hist', 'slow', 'fast', 'full', 'half'].every((k) => by[k])
  }, 30000).catch(() => {}); v.found = Object.keys(by); v.foundMs = Date.now() - v.openedAt
  // What a terminal that wasn't recognised shows: in the runtime's text, its screen, and the window itself.
  const lost = Object.keys(t).filter((k) => !by[k])
  if (lost.length) {
    const list = (await o.rpc('terminal.list', {})).terminals; for (const x of list) { const r = await o.rpc('terminal.read', { terminal: x.handle, limit: 2000 }).catch((e) => ({ error: e.message })), sc = await o.rpc('terminal.read', { terminal: x.handle, screen: true }).catch((e) => ({ error: e.message })); say('SHOWS', v.name, Object.entries(by).find(([, h]) => h === x.handle)?.[0] ?? 'UNKNOWN', j({ ...x, text: r.terminal?.tail.slice(-6), n: r.terminal?.tail.length, err: r.error, screen: sc.terminal?.tail?.slice(0, 14), rest: sc.terminal && { ...sc.terminal, tail: undefined }, serr: sc.error }, 3500)) }
    say('LOGS', j(lost.map((k) => [k, fs.existsSync(join(o.ud, k + '.json')) && log(o, k), Date.now()]))); await o.page?.screenshot({ path: join(OUT, `lost-${v.arm ?? v.wait}-${v.i ?? ''}.png`), timeout: 8000 }).catch(() => {})
  }
  const send = (k, text, enter) => o.rpc('terminal.send', { terminal: by[k], text, enter }).catch((e) => { (v.sendErrors ??= []).push(k + ': ' + e.message.slice(0, 120)) })
  const back = (k, sh) => Object.assign(new L.Term(o, by[k], sh), { keep: t[k].keep })
  v.hist = numbers(await tail(o, by.hist), 'HIST'); v.hist = { lines: new Set(v.hist).size, broken: broken(v.hist).length }
  v.histAnswers = await back('hist', 'cmd.exe').answers().catch((e) => e.message)
  const fast = numbers(await tail(o, by.fast), 'FAST'); v.fast = { lines: fast.length, broken: broken(fast).slice(0, 5) }
  await sleep(3000); const slow = numbers(await tail(o, by.slow), 'SLOW'); v.slow = { from: slow[0], to: slow.at(-1), lines: slow.length, broken: broken(slow).slice(0, 5) }
  const fast2 = numbers(await tail(o, by.fast), 'FAST'); v.fast2 = { lines: fast2.length, broken: broken(fast2).slice(0, 5), on: fast2.at(-1) > fast.at(-1) }
  await send('full', 'abc', false); await sleep(700); const s1 = (await tail(o, by.full, { screen: true })).join('\n'); await sleep(500); const s2 = (await tail(o, by.full, { screen: true })).join('\n'), f = (s) => Number(/frame (\d+)/.exec(s)?.[1])
  v.full = { moves: f(s2) > f(s1), keys: /KEYS\[(.*?)\]/.exec(s2)?.[1], tops: s2.split('FULLTOP').length - 1, ends: s2.split('FULLEND').length - 1, rows: (s2.match(/row\d ####/g) ?? []).length }
  await send('half', '-END")', true); await sleep(1500); v.half = (await tail(o, by.half)).some((l) => l.trim() === 'HALF-END')
  v.pauses = Object.fromEntries(['slow', 'fast', 'full'].map((k) => [k, log(o, k).worst]))
  v.ok = v.hist.lines === 300 && !v.hist.broken && typeof v.histAnswers === 'number' && !v.slow.broken.length && v.slow.lines > 100 && !v.fast.broken.length && v.fast.lines > 100 && !v.fast2.broken.length && v.fast2.on && v.full.moves && v.full.keys === 'abc' && v.full.tops === 1 && v.full.ends === 1 && v.full.rows === 8 && v.half
}
const daemons = (o) => L.procs().filter((p) => /daemon-entry/.test(p.cmd ?? '') && (p.cmd ?? '').toLowerCase().includes(o.ud.toLowerCase())).map((p) => `${p.pid}:${p.name}`)
const reopen = async () => {
  fresh(A)
  // Node is the control: the same programs, the same closing and opening, but its daemon is not replaced.
  for (let i = 0; i < 3; i++) for (const arm of i ? ['bun'] : ['bun', 'node']) {
    const o = new Orca(newProfile(arm))
    await check(`reopen ${i} ${arm}`, async () => {
      await o.open(); const t = await setup(o); if (arm === 'bun') await until('the copy is ready', () => fs.existsSync(join(dir(o), 'ready-for')), 180000); else await sleep(15000)
      const d = o.daemon(), before = shells(o); need(d.kind === 'node', j(d)); await o.quit(); need(L.alive(d.pid), 'the daemon ended with the app'); const closed = log(o, 'slow').worst
      o.log = ''; const at = Date.now(); await o.open(); const v = { name: 'reopen', i, arm, closedPause: closed, openedAt: Date.now() }; await after(o, t, v)
      const a = o.daemon(), now = shells(o); Object.assign(v, { kept: before.length === 5 && before.every((s) => now.includes(s)), kind: a.kind, samePid: a.pid === d.pid, oldAlive: L.alive(d.pid), daemons: daemons(o), hosts: o.hosts().length, seconds: Math.round((Date.now() - at) / 1000), said: said(o) }); keep(v)
      need(v.ok && v.kept && v.daemons.length === 1 && v.hosts === 1 && a.kind === arm && (arm === 'node') === v.samePid, 'not good')
    })
    await end(o)
  }
  // The handover fails halfway: the new daemon is ended at some moment after it was ready.
  for (const wait of [0, 0, 80, 100, 120, 140]) {
    const o = new Orca(newProfile('bun'))
    await check(`new daemon ended ${wait} ms after it was ready`, async () => {
      await o.open(); const t = await setup(o); await until('the copy is ready', () => fs.existsSync(join(dir(o), 'ready-for')), 180000)
      const d = o.daemon(), before = shells(o), runDir = join(o.ud, 'daemon'); await o.quit(); let hit; const begun = Date.now()
      const w = setInterval(() => { if (hit) return; const f = fs.readdirSync(runDir).find((x) => /^\.ho-.*\.pid$/.test(x)); if (!f) return; try { const pid = JSON.parse(fs.readFileSync(join(runDir, f), 'utf8')).pid; hit = { pid, after: Date.now() - begun }; setTimeout(() => { try { process.kill(pid, 'SIGKILL'); hit.ended = true } catch (e) { hit.ended = e.code } }, wait) } catch { hit = undefined } }, 2)
      o.log = ''; const v = { name: 'halfway', wait, openedAt: Date.now() }
      try { await o.open(); await sleep(2000); v.hit = hit; v.keptShells = before.filter((s) => shells(o).includes(s)).length + '/' + before.length; await after(o, t, v) } finally { clearInterval(w) }
      const a = o.daemon(); Object.assign(v, { kind: a.kind, samePid: a.pid === d.pid, daemons: daemons(o), said: said(o) }); const n = await o.create('cmd.exe', 60000).then((x) => x.promptMs, (e) => e.message); v.newTerminal = n; keep(v)
      need(hit, 'the new daemon was never seen'); need(v.ok, 'not good')
    })
    await end(o)
  }
}
await check('ran to its end', () => ({ nodefile, reopen })[process.argv[2]]())
say(`RESULT good=${L.tally.good} bad=${L.tally.bad}`); process.exit(L.tally.bad ? 1 : 0)
