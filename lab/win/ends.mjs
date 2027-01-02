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
const shells = (o) => o.family().filter((p) => /^(cmd|powershell)\.exe$/i.test(p.name)).map((p) => `${p.pid}:${p.name}:${p.born}`).toSorted()
const end = async (o) => { if (o.main && L.alive(o.main)) await o.quit().catch(() => {}); await o.stopDaemons().catch((e) => say(e.message)); o.destroy(); await sleep(1000) }
const A = process.env.SETUP, B = process.env.SETUP_B
const three = async (o) => [await o.create('cmd.exe', 120000), await o.create('cmd.exe'), await o.create('powershell.exe', 120000)]

const nodefile = async () => {
  const vA = fresh(A)
  const o1 = new Orca(newProfile('node'))
  await check('run file in the real app, and a clean stop', async () => {
    await o1.open(); await three(o1); const d = o1.daemon(); need(d.kind === 'node', j(d))
    await until('sign-in id', () => run(o1).windowsLogonId, 20000)
    const v = { files: runs(o1), pidRight: run(o1).pid === d.pid, sign: /^S-1-5-5-\d+-\d+$/.test(run(o1).windowsLogonId), boot: !!run(o1).bootId }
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
const reopen = async () => {
  fresh(A)
  for (let i = 0; i < 4; i++) {
    const o = new Orca(newProfile('bun'))
    await check(`reopen ${i}`, async () => {
      await o.open(); const ts = await three(o), lines = Array.from({ length: 60 }, (_, k) => `HIST${i}x${k}y`)
      need(o.daemon().kind === 'node', `first daemon ${j(o.daemon())}`)
      await ts[0].send(`for /L %k in (0,1,59) do @echo HIST${i}x%ky`); await ts[0].answers()
      // One shell works on while the app is closed and the daemon is replaced.
      const f = join(o.ud, 'count.txt'); await ts[1].send(`for /L %k in (1,1,90) do @(echo %k>>"${f}" & ping -n 2 127.0.0.1 >nul)`)
      await until('the copy is ready', () => fs.existsSync(join(dir(o), 'ready-for')), 180000); const d = o.daemon(), before = shells(o)
      await o.quit(); need(L.alive(d.pid), 'the daemon ended with the app'); const n = () => fs.readFileSync(f, 'utf8').trim().split(/\s+/).length, n0 = n()
      o.log = ''; const at = Date.now(); await o.open(); const same = [!!(await o.find(ts[0]).catch(() => null)), null, !!(await o.find(ts[2]).catch(() => null))]
      const a = o.daemon(), after = shells(o), all = (await o.rpc('terminal.list', {})).terminals; let text = ''
      for (const x of all) text += await new L.Term(o, x.handle, 'cmd.exe').text().catch(() => '')
      await sleep(4000); const v = { name: 'reopen', i, before, after, kept: before.every((s) => after.includes(s)), same, kind: a.kind, live: a.live, oldDaemonAlive: L.alive(d.pid), terminals: all.length, history: lines.filter((l) => text.includes(l)).length + '/60', counted: [n0, n(), Math.round((Date.now() - at) / 1000)], said: said(o) }
      const t = await o.create('cmd.exe', 60000); v.newTerminalMs = t.promptMs; keep(v)
      need(v.kept && same[0] && same[2] && a.kind === 'bun' && a.live === 1 && n() > n0 + 3, 'not good')
    })
    await end(o)
  }
  // Is the 30-50 ms longest main-thread block while the copy is made the copy's, or the app's own?
  for (const arm of ['bun', 'node', 'node', 'bun', 'bun', 'node']) {
    const o = new Orca(newProfile(arm)); await check(`longest block ${arm}`, async () => {
      await o.open(); await o.create('cmd.exe', 120000)
      await o.app.evaluate(() => { const h = process.getBuiltinModule('node:perf_hooks').monitorEventLoopDelay({ resolution: 5 }); h.enable(); globalThis.__d = h; globalThis.__m = []; globalThis.__t = setInterval(() => { __m.push(Math.round(h.max / 1e6)); h.reset() }, 1000) })
      await sleep(30000); const m = await o.app.evaluate(() => (clearInterval(globalThis.__t), globalThis.__m)); keep({ name: 'longest block per second', arm, copyMade: fs.existsSync(join(dir(o), 'ready-for')), ms: m, said: said(o) })
    }); await end(o)
  }
}
await check('ran to its end', () => ({ nodefile, reopen })[process.argv[2]]())
say(`RESULT good=${L.tally.good} bad=${L.tally.bad}`); process.exit(L.tally.bad ? 1 : 0)
