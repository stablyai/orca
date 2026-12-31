// LAB ONLY. node win.mjs start|memory|typing|disk|trace. Rule: RULE.md
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { join, resolve } from 'node:path'
import * as L from './lib.mjs'
const { say, check, need, sleep, until, j, Orca, newProfile, LAB, APP, RUNTIME, procs, ps } = L
const TRIAL = process.env.TRIAL === '1', ROUND = Number(process.env.ROUND ?? 1), DEFENDER = process.env.DEFENDER === 'on'
const OUT = 'C:\\wd3\\out', HOOK = fs.readFileSync(join(import.meta.dirname, 'hook.js'), 'utf8')
fs.mkdirSync(OUT, { recursive: true })
const limit = setTimeout(() => { say('FAIL the case ran out of time'); process.exit(3) }, (TRIAL ? 25 : 120) * 60000); limit.unref()
const rows = {}, keep = (k, v) => { (rows[k] ??= []).push(v); fs.writeFileSync(join(OUT, `${process.argv[2]}.json`), JSON.stringify(rows)) }
const kindOf = (arm) => (arm.startsWith('bun') ? 'bun' : 'node')
const rotate = (a, n) => a.map((_, i) => a[(i + n) % a.length])
const script = (f, args = []) => {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, f), ...args], { encoding: 'utf8', windowsHide: true, timeout: 600000, maxBuffer: 1 << 28 })
  need(r.status === 0, `${f} ${args[1] ?? ''}: ${r.status} ${r.stdout.slice(-500)} ${r.stderr.slice(-800)}`)
  return r.stdout
}
const profileDir = (o) => join(process.env.LOCALAPPDATA, 'Orca', 'daemon-host-profiles', createHash('sha256').update(resolve(o.ud).toLowerCase()).digest('hex').slice(0, 16))
const markers = (o) => { const d = join(o.ud, 'runtime', 'bun-aot-failures'); return fs.existsSync(d) ? fs.readdirSync(d) : [] }
const right = (o, arm) => { const d = o.daemon(); need(d.kind === kindOf(arm) && d.live === 1, `daemon ${j(d)}, wanted ${arm}; ${j(o.log.split('\n').filter((l) => /daemon|bun/i.test(l)).slice(-8), 2500)}`); return d }
const protection = () => ps('(Get-MpComputerStatus).RealTimeProtectionEnabled')

// ---- start
const sig = (p) => { const s = fs.statSync(p, { bigint: true }); return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':') }
const span = (l) => (l.length ? Math.max(...l.map((r) => r.end)) - Math.min(...l.map((r) => r.at)) : 0)
const oneStart = async (o, arm, step, memo) => {
  await o.openTimed(HOOK.replace('MEMO', () => JSON.stringify(memo ?? null)))
  const t = await o.create('powershell.exe', 120000), end = Date.now() - 0
  const second = (await o.create('powershell.exe', 120000)).promptMs
  const { marks, reads } = await o.ev('globalThis.__lab')
  const d = right(o, arm), at = Object.fromEntries(marks.map(([n, k]) => [k, n]))
  need(at.spawn && at.ready, `this start launched no daemon: ${j(marks)}`)
  const done = reads.filter((r) => r.end && r.at < at.ready), big = done.filter((r) => /orca-runtime.*\.exe/i.test(r.p)), host = done.filter((r) => !big.includes(r))
  const v = {
    arm, step, defender: DEFENDER, runner: ROUND, pause: o.runningAt - o.openedAt, total: t.askedAt + t.promptMs - o.runningAt, answers: o.answersAt - o.runningAt, asked: t.promptMs,
    bunHash: span(big.filter((r) => !r.how)), bunCopy: span(big.filter((r) => r.how)), hostFiles: span(host), hostCount: host.length,
    beforeSpawn: at.spawn - o.runningAt, spawnCall: at.spawned - at.spawn, spawnToReady: at.ready - at.spawned, readyToPrompt: t.askedAt + t.promptMs - at.ready, second, pid: d.pid, memo: done.filter((r) => r.memo).length
  }
  need(end > 0 && !markers(o).some((m) => /windows-daemon/.test(m)), `marker ${j(markers(o))}`)
  keep('start', v)
  if (rows.start.length <= 12) say(j(v), 'READS', j(done.map((r) => [r.how ?? (r.memo ? 'known' : 'hash'), r.p.slice(-60), Math.round(r.at - o.runningAt), Math.round(r.end - r.at), r.size]), 6000))
  need(!(await o.quit()).forced, 'the app had to be killed')
  need((await o.stopDaemons()) >= 1, 'no daemon to stop')
  return reads
}
const start = async () => {
  const ARMS = ['node', 'bun', 'bunonce', 'node2'], N = TRIAL ? 1 : 10
  say('protection', protection())
  need(protection() === (DEFENDER ? 'True' : 'False'), 'Defender is not in the wanted state')
  for (let i = 0; i < N; i++) for (const arm of rotate(ARMS, i + ROUND)) {
    const o = new Orca(newProfile(kindOf(arm)))
    await check(`round ${i} ${arm}`, async () => {
      await oneStart(o, arm, 'new profile')
      const reads = await oneStart(o, arm, 'warm-up')
      let memo
      if (arm === 'bunonce') memo = Object.fromEntries([...new Set(reads.filter((r) => !r.how).map((r) => r.p))].filter((p) => fs.existsSync(p)).map((p) => [p, { sig: sig(p), sha: L.sha(p) }]))
      for (let k = 0; k < (TRIAL ? 1 : 3); k++) await oneStart(o, arm, 'next start', memo)
      if (DEFENDER) { ps('Set-MpPreference -DisableRealtimeMonitoring $true; Start-Sleep 3; Set-MpPreference -DisableRealtimeMonitoring $false; Start-Sleep 5'); need(protection() === 'True', 'protection did not come back') }
      script('purge.ps1')
      await oneStart(o, arm, 'after a restart', memo)
    })
    o.destroy(); await sleep(500)
    fs.rmSync(profileDir(o), { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
    fs.rmSync(o.ud, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  }
}

// ---- memory
const MB = (n) => Math.round((Number(n) / 1048576) * 10) / 10
const take = (o, arm, terminals, when) => {
  const all = procs(), d = right(o, arm), own = o.family(all)
  const perf = new Map([JSON.parse(ps('Get-CimInstance Win32_PerfRawData_PerfProc_Process | select IDProcess,WorkingSet,WorkingSetPrivate,PrivateBytes | ConvertTo-Json -Compress'))].flat().map((p) => [p.IDProcess, p]))
  const sum = (l) => { const s = { n: l.length, privateWs: 0, sharedWs: 0, commit: 0 }; for (const p of l) { const q = perf.get(p.pid); need(q, `no numbers for ${p.name}`); s.privateWs += MB(q.WorkingSetPrivate); s.sharedWs += MB(q.WorkingSet - q.WorkingSetPrivate); s.commit += MB(q.PrivateBytes) } return s }
  const shell = (p) => /^(cmd|powershell|pwsh|bash|more)\.exe$/i.test(p.name), shells = own.filter(shell).length
  const me = own.filter((p) => p.pid === d.pid), rest = own.filter((p) => !shell(p) && p.pid !== d.pid)
  need(shells === terminals, `${shells} shells, wanted ${terminals}: ${j(own.map((p) => p.name))}`)
  const v = { arm, terminals, when, runner: ROUND, pid: d.pid, daemon: sum(me), service: sum([...me, ...rest]), helpers: rest.map((p) => p.name).toSorted().join(' ') }
  keep('memory', v); say(j(v))
}
const FLOOD = join(LAB, 'flood.txt')
const memory = async () => {
  fs.writeFileSync(FLOOD, Array.from({ length: 105000 }, (_, i) => `${i} \x1b[3${i % 8}m${'abcdefghij'.repeat(8)}\x1b[0m`).join('\r\n'))
  const pairs = ROUND % 2 ? [[0, 20], [1, 5]] : [[1, 5], [0, 20]]
  for (const counts of pairs) {
    const open = []
    for (const n of rotate(counts, ROUND >> 1)) for (const arm of rotate(['node', 'bun', 'node2'], ROUND)) {
      const o = new Orca(newProfile(kindOf(arm))), x = { o, arm, n, ts: [] }
      open.push(x)
      await check(`memory ${n} ${arm}: opened`, async () => {
        await o.open()
        if (!n) { await until('daemon', () => o.daemon(), 20000).catch(async () => { say('no daemon without a terminal; one is opened and closed'); await (await o.create('cmd.exe')).close(); await sleep(3000) }) }
        for (let i = 0; i < n; i++) x.ts.push(await o.create('cmd.exe', 90000))
        x.at = Date.now(); right(o, arm); x.good = true
      })
    }
    const each = async (when, wait, from = 'at') => { for (const x of open.filter((y) => y.good)) { await sleep(Math.max(0, x[from] + wait - Date.now())); await check(`memory ${x.n} ${x.arm} ${when}`, () => take(x.o, x.arm, x.n, when)) } }
    await each('after start', 60000)
    await each('after 30 min', TRIAL ? 90000 : 30 * 60000)
    for (const x of open.filter((y) => y.good && y.n)) await check(`work ${x.n} ${x.arm}`, async () => {
      for (let i = 0; i < Math.max(1, Math.round(10 / x.n)); i++) { for (const t of x.ts) await t.send(`type ${FLOOD}`); await sleep(500); for (const t of x.ts) await t.answers(240000) }
      x.worked = Date.now()
    })
    for (const x of open) x.good &&= !!x.worked
    await each('5 min after 100 MB or more of output', TRIAL ? 20000 : 300000, 'worked')
    say('machine', ps('Get-CimInstance Win32_OperatingSystem | select TotalVisibleMemorySize,FreePhysicalMemory,TotalVirtualMemorySize,FreeVirtualMemory | ConvertTo-Json -Compress'))
    for (const x of open) { await x.o.quit().catch(() => {}); await x.o.stopDaemons().catch((e) => say(e.message)); x.o.destroy() }
    await sleep(3000)
  }
}

// ---- typing, in the real window of this disposable machine
const ui = (o) => {
  const p = o.page, tabs = () => p.locator('[data-testid="sortable-tab"]:visible')
  const active = () => p.locator('[data-testid="sortable-tab"][data-active="true"]:visible').first()
  const pane = async () => p.locator(`.terminal-pane-root[data-terminal-tab-id="${await active().getAttribute('data-tab-id')}"]`).first()
  const screen = async () => (await (await pane()).locator('.xterm-rows').first().innerText()).replaceAll('\u00a0', ' ')
  const see = (re, ms = 30000) => until(`${re}`, async () => re.test(await screen()), ms, 100)
  const type = async (text, enter = true) => { await (await pane()).locator('.xterm').first().click(); await p.keyboard.type(text, { delay: 3 }); if (enter) await p.keyboard.press('Enter') }
  const clear = async () => { for (let i = 0; i < 4 && (await p.locator('[role=dialog]:visible, [role=menu]:visible, [role=alertdialog]:visible').count()); i++) { await p.keyboard.press('Escape'); await sleep(250) } for (const n of ['Got it', 'Skip', 'Not now']) { const b = p.getByRole('button', { name: n, exact: true }).first(); if (await b.isVisible().catch(() => false)) await b.click({ timeout: 2000 }).catch(() => {}) } }
  return { p, tabs, screen, see, type, clear, pick: async (i) => { await tabs().nth(i).click(); await sleep(600) } }
}
const key = async (p) => {
  const wait = p.evaluate(() => new Promise((done) => {
    const r = [...document.querySelectorAll('.xterm-rows')].find((x) => x.checkVisibility() && x.offsetParent)
    let t = 0
    const k = () => (t = performance.now()), end = (v) => { o.disconnect(); removeEventListener('keydown', k, true); done(v) }
    const o = new MutationObserver(() => t && end(performance.now() - t))
    addEventListener('keydown', k, true); o.observe(r, { childList: true, subtree: true, characterData: true }); setTimeout(() => end(-1), 5000)
  }))
  await sleep(30); await p.keyboard.press('x')
  const v = Math.round((await wait) * 10) / 10
  await sleep(90)
  return v
}
const typing = async () => {
  const KEYS = TRIAL ? 20 : 120
  for (let s = 0; s < (TRIAL ? 1 : 3); s++) for (const arm of rotate(['node', 'bun', 'node2'], s + ROUND)) {
    const o = new Orca(newProfile(kindOf(arm), { terminalWindowsShell: 'cmd.exe', terminalGpuAcceleration: 'off', sidebarSectionsIntro: 'dismissed', uiLanguage: 'en' }))
    await check(`typing ${s} ${arm}`, async () => {
      await o.open()
      await o.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(1500, 950); w.show() })
      const u = ui(o), row = u.p.locator('[role=option][data-worktree-id]').first()
      try {
        await row.waitFor({ timeout: 30000 }); await sleep(1500); await u.clear(); await row.click(); await sleep(2500); await u.clear()
        while ((await u.tabs().count()) < 2) { const n = await u.tabs().count(); await u.p.keyboard.press('Control+t'); await until('tab', async () => (await u.tabs().count()) > n); await sleep(1500) }
        const measure = async (what, extra = {}) => {
          await u.pick(0); await u.type('cls'); await sleep(500); const ms = []
          for (let i = 0; i < KEYS; i++) ms.push(await key(u.p))
          const x = (await u.screen()).split('x').length - 1
          await u.p.keyboard.press('Escape'); await sleep(300)
          need(ms.every((m) => m > 0) && x >= KEYS, `keys lost: ${x} of ${KEYS}, ${ms.filter((m) => m < 0).length} never drawn`)
          return { arm, what, session: s, runner: ROUND, ms, ...extra }
        }
        await u.see(/>\s*$/m); right(o, arm)
        keep('typing', await measure('idle'))
        for (const rate of [3, 10]) {
          const f = join(LAB, `flood-${arm}-${s}-${rate}`)
          await u.pick(1); await u.type(`node ${join(import.meta.dirname, 'paced.cjs')} ${rate} ${f}`); await sleep(3000)
          const sent = () => Number(fs.readFileSync(f, 'utf8') || 0), a = sent(), t = Date.now()
          const m = await measure(`beside ${rate} MB/s`), got = (sent() - a) / 1e6 / ((Date.now() - t) / 1000)
          need(got > 0.5, `the output did not run: ${got}`)
          keep('typing', { ...m, rate: Math.round(got * 100) / 100 })
          say(arm, m.what, 'median', L.quantile(m.ms, 0.5), 'p95', L.quantile(m.ms, 0.95), 'really', got.toFixed(2), 'MB/s')
          await u.pick(1); await u.p.keyboard.press('Control+c'); await sleep(2500); await u.type('cls'); await sleep(500)
        }
        right(o, arm)
      } catch (e) { await u.p.screenshot({ path: join(OUT, `typing-${s}-${arm}.png`), timeout: 8000 }).catch(() => {}); throw e }
      await o.quit(); await o.stopDaemons()
    })
    o.destroy(); await sleep(1500)
  }
}

// ---- disk
const size = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).reduce((n, e) => n + fs.statSync(join(e.parentPath, e.name)).size, 0) : 0)
const disk = async () => {
  const version = L.appVersion()
  for (const arm of ['node', 'bun']) {
    const o = new Orca(newProfile(arm))
    await check(`disk ${arm}`, async () => {
      await o.open(); await o.create('cmd.exe'); right(o, arm)
      const d = join(profileDir(o), version)
      const r = { arm, installed: size(APP), profile: size(profileDir(o)), bunCopy: size(join(d, 'bun-aot')), nodeCopy: size(d) - size(join(d, 'bun-aot')), nodeUsed: fs.readdirSync(d).map((x) => [x, size(join(d, x))]), family: o.family().map((p) => p.exe) }
      keep('disk', r); await o.quit(); await o.stopDaemons(); return r
    })
    o.destroy()
  }
  const setup = process.env.SETUP
  for (const how of ['copy', 'link']) {
    const o = new Orca(newProfile('bun'))
    await check(`reinstall with a live Bun daemon on a ${how}`, async () => {
      const target = join(profileDir(o), version, 'bun-aot', `orca-runtime-${L.sha(RUNTIME).slice(0, 16)}.exe`)
      if (how === 'link') { fs.mkdirSync(join(target, '..'), { recursive: true }); fs.linkSync(RUNTIME, target) }
      await o.open()
      const t = await o.create('cmd.exe'), d = right(o, 'bun')
      need(d.exe.toLowerCase() === target.toLowerCase(), j(d))
      const before = { links: fs.statSync(target).nlink, exe: d.exe }
      await o.quit()
      const r = L.install(setup, ['--updated', '/S'])
      const alive = L.alive(d.pid)
      const after = { install: r, daemonAlive: alive, targetThere: fs.existsSync(target), links: fs.existsSync(target) ? fs.statSync(target).nlink : null, runtimeThere: fs.existsSync(RUNTIME), sameFile: fs.existsSync(RUNTIME) && fs.existsSync(target) && fs.statSync(RUNTIME, { bigint: true }).ino === fs.statSync(target, { bigint: true }).ino }
      say('REINSTALL', how, j({ before, after })); keep('reinstall', { how, before, after })
      await o.open(); after.sameShell = !!(await o.find(t).catch(() => null)); keep('reinstall', { how, sameShell: after.sameShell })
      await o.quit(); await o.stopDaemons()
      return after
    })
    o.destroy(); await sleep(1500)
  }
  await check('NTFS compression of the copy', () => {
    for (const how of ['none', 'XPRESS4K', 'XPRESS16K', 'LZX']) {
      const f = join(LAB, `c-${how}.exe`)
      fs.copyFileSync(RUNTIME, f)
      const t = Date.now()
      if (how !== 'none') spawnSync('compact.exe', ['/c', '/a', '/f', `/exe:${how}`, f], { windowsHide: true })
      const ms = Date.now() - t
      const onDisk = Number(ps(`Add-Type 'using System.Runtime.InteropServices; public class S { [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern uint GetCompressedFileSizeW(string f, out uint h); }'; $h=[uint32]0; [S]::GetCompressedFileSizeW('${f}',[ref]$h)`))
      const run = []
      for (let i = 0; i < 6; i++) { if (i < 3) script('purge.ps1'); const a = performance.now(); const r = spawnSync(f, ['--version'], { windowsHide: true }); need(r.status === 0, j(String(r.stderr))); run.push(Math.round(performance.now() - a)) }
      const v = { how, compressMs: ms, onDiskMB: MB(onDisk), coldMs: run.slice(0, 3), warmMs: run.slice(3) }
      keep('compact', v); say(j(v))
    }
  })
}

// ---- trace: what the first shell waits for
const tracer = async (name) => {
  const dir = join(LAB, `trace-${name}`)
  fs.mkdirSync(dir, { recursive: true })
  let text = '', ended = null
  const c = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, 'trace.ps1'), '-Mode', 'defender', '-Dir', dir, '-Seconds', '40'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  for (const s of ['stdout', 'stderr']) c[s].on('data', (d) => (text += d))
  const over = new Promise((ok) => c.on('exit', (x) => ok((ended = x))))
  await until('Defender recording', () => ended !== null || spawnSync('wpr.exe', ['-status'], { encoding: 'utf8', windowsHide: true }).stdout.includes('Time since start'), 30000, 300)
  if (ended !== null) say('Defender recording is not available', text.slice(-400))
  script('trace.ps1', ['-Mode', 'start', '-Dir', dir])
  return {
    end: () => script('trace.ps1', ['-Mode', 'end', '-Dir', dir]),
    report: async (from, to) => { await over; const r = script('trace.ps1', ['-Mode', 'read', '-Dir', dir, '-From', String(from), '-To', String(to)]); fs.rmSync(dir, { recursive: true, force: true }); return r.split(/\r?\n/).filter(Boolean) }
  }
}
const trace = async () => {
  say('protection', protection())
  for (let i = 0; i < (TRIAL ? 1 : 3); i++) for (const arm of rotate(['node', 'bun'], i)) {
    const o = new Orca(newProfile(arm))
    await check(`trace ${i} ${arm}`, async () => {
      for (const step of ['new profile', 'next start']) {
        const t = await tracer(`${arm}${i}${step[0]}`)
        let a, m
        try { await o.openTimed(HOOK.replace('MEMO', 'null')); a = await o.create('powershell.exe', 120000); m = await o.ev('globalThis.__lab') } finally { t.end() }
        right(o, arm)
        const ready = m.marks.find((x) => x[1] === 'ready')?.[0], from = Math.min(ready, a.askedAt), to = a.askedAt + a.promptMs
        const l = await t.report(from, to)
        say('TRACE', i, arm, step, 'ready to prompt', Math.round(to - ready), 'asked to prompt', a.promptMs)
        fs.writeFileSync(join(OUT, `trace-${i}-${arm}-${step.replace(' ', '-')}.txt`), [`from ready=${Math.round(ready - from)} asked=${a.askedAt - from} prompt=${Math.round(to - from)}`, ...l].join('\n'))
        await o.quit(); await o.stopDaemons()
      }
    })
    o.destroy(); await sleep(1000)
  }
}
const which = process.argv[2]
const r = L.install(process.env.SETUP)
need(r.exit === 0, j(r))
say('installed', j(r), 'runtime', fs.statSync(RUNTIME).size, L.sha(RUNTIME), j([L.signature(L.EXE), L.signature(RUNTIME)]))
await check(`${which} ran to its end`, () => ({ start, memory, typing, disk, trace })[which]())
say(`RESULT ${which} good=${L.tally.good} bad=${L.tally.bad}`)
process.exit(L.tally.bad ? 1 : 0)
