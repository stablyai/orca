// LAB ONLY. node win.mjs start|memory|typing|disk|trace. Rule: RULE.md
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { join, resolve } from 'node:path'
import * as L from './lib.mjs'
const { Term, say, check, need, sleep, until, j, Orca, newProfile, LAB, APP, RUNTIME, procs, ps } = L
const TRIAL = process.env.TRIAL === '1', ROUND = Number(process.env.ROUND ?? 1), DEFENDER = process.env.DEFENDER === 'on'
const OUT = 'C:\\wd3\\out', HOOK = fs.readFileSync(join(import.meta.dirname, 'hook.js'), 'utf8')
fs.mkdirSync(OUT, { recursive: true })
const limit = setTimeout(() => { say('FAIL the case ran out of time'); process.exit(3) }, (TRIAL ? 150 : 160) * 60000); limit.unref()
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
const span = (l) => { let sum = 0, to = 0; for (const r of l.toSorted((a, b) => a.at - b.at)) { sum += Math.max(0, r.end - Math.max(r.at, to)); to = Math.max(to, r.end) } return sum }
const oneStart = async (o, arm, step, memo) => {
  await o.openTimed(HOOK.replace('MEMO', () => JSON.stringify(memo ?? null)).replace('MODE', () => JSON.stringify(/^bun(big|worker|par|early)$/.exec(arm)?.[1] ?? '')))
  const t = await o.create('cmd.exe', 120000)
  const second = (await o.create('powershell.exe', 120000)).promptMs
  const { marks, reads, ...also } = await o.ev('globalThis.__lab')
  const d = right(o, arm), at = Object.fromEntries(marks.map(([n, k]) => [k, n]))
  need(at.spawn && at.ready, `this start launched no daemon: ${j(marks)}`)
  const done = reads.filter((r) => r.end && !/resources.plugins/i.test(r.p) && r.at < at.ready), big = done.filter((r) => /orca-runtime.*\.exe/i.test(r.p)), host = done.filter((r) => !big.includes(r))
  const v = {
    arm, step, defender: DEFENDER, runner: ROUND, pause: o.runningAt - o.openedAt, total: t.askedAt + t.promptMs - o.runningAt, answers: o.answersAt - o.runningAt, asked: t.promptMs,
    bunHash: span(big.filter((r) => !r.how)), bunCopy: span(big.filter((r) => r.how)), hostFiles: span(host), hostCount: host.length,
    beforeSpawn: at.spawn - o.runningAt, spawnCall: at.spawned - at.spawn, spawnToReady: at.ready - at.spawned, readyToPrompt: t.askedAt + t.promptMs - at.ready, second, pid: d.pid, memo: done.filter((r) => r.memo).length,
    big: big.map((r) => ({ what: r.how ?? (/Programs/i.test(r.p) ? 'installed' : 'copy'), at: Math.round(r.at - o.runningAt), ms: Math.round(r.end - r.at), busy: r.busy, cpu: r.cpu, pieces: r.n, thread: r.thread }))
  }
  need(!markers(o).some((m) => /windows-daemon/.test(m)), `marker ${j(markers(o))}`)
  if (also.copiesError || also.earlyError) v.also = also
  keep('start', v)
  if (rows.start.length <= 8) say(j(v), 'READS', j(done.toSorted((a, b) => b.end - b.at - a.end + a.at).slice(0, 14).map((r) => [r.how ?? (r.memo ? 'known' : 'hash'), r.p.slice(-60), Math.round(r.at - o.runningAt), Math.round(r.end - r.at), r.size]), 6000))
  need(!(await o.quit()).forced, 'the app had to be killed')
  need((await o.stopDaemons()) >= 1, 'no daemon to stop')
  return reads
}
// Starts as people have them: several terminals come back by themselves, or none and the first is asked for at once.
const realStart = async (o, arm, step, count, memo = null) => {
  await o.openTimed(HOOK.replace('MEMO', () => JSON.stringify(memo)).replace('MODE', () => JSON.stringify(/^bun(nowait|wait|skip|seq)$/.exec(arm)?.[1] ?? '')))
  const shells = []
  if (step === 'nothing open') { const t = await o.create('cmd.exe', 120000); shells.push(t.askedAt + t.promptMs - o.runningAt) } else {
    // An answer, not a prompt: the text of a restored terminal already holds its old prompt.
    const seen = new Map(), n = Math.floor(Math.random() * 1e6), end = Date.now() + 120000
    while (seen.size < count && Date.now() < end) {
      const all = await o.rpc('terminal.list', {}).then((r) => r.terminals, () => [])
      await Promise.all(all.filter((x) => !seen.has(x.handle)).map(async (x) => {
        const t = new Term(o, x.handle, 'cmd.exe')
        if ((await t.text().catch(() => '')).includes(`M42${n}x`)) return seen.set(x.handle, Date.now() - o.runningAt)
        await t.send(L.MARK['cmd.exe'](n)).catch(() => {})
      }))
      await sleep(40)
    }
    need(seen.size >= count, `${seen.size} of ${count} terminals came back`)
    shells.push(...[...seen.values()].toSorted((a, b) => a - b))
  }
  const { marks, reads, late } = await o.ev('globalThis.__lab'), at = Object.fromEntries(marks.toReversed().map(([n, k]) => [k, Math.round(n - o.runningAt)]))
  const d = o.daemon(); need(d.live === 1 && (arm.startsWith('bun') || d.kind === 'node'), `daemon ${j(d)}`) // a Bun arm may fall back; which one ran is part of the result
  const v = { arm, step, kind: d.kind, threads: o.threads, lookedAt: late && Math.round(late - o.runningAt), spawnCall: at.spawned - at.spawn, defender: DEFENDER, runner: ROUND, first: shells[0], last: shells.at(-1), shells, marks: at, answers: o.answersAt - o.runningAt, big: reads.filter((r) => /orca-runtime.*\.(exe|tmp)/i.test(r.p)).map((r) => ({ what: r.how ?? (/Programs/i.test(r.p) ? 'installed' : 'copy'), at: Math.round(r.at - o.runningAt), ms: Math.round(r.end - r.at), busy: r.busy, thread: r.thread })) }
  keep('real', v); say(j(v, 2500))
}
const real = async () => {
  const ARMS = (process.env.ARMS ?? 'node bun bunnowait bunwait node2').split(' '), N = TRIAL ? 3 : 5, COUNT = 5
  need(protection() === (DEFENDER ? 'True' : 'False'), 'Defender is not in the wanted state')
  for (let i = 0; i < N; i++) for (const arm of rotate(ARMS, i + ROUND)) {
    const o = new Orca(newProfile(kindOf(arm), { terminalWindowsShell: 'cmd.exe' }))
    await check(`real ${i} ${arm}`, async () => {
      await o.open(); for (let k = 0; k < COUNT; k++) await o.create('cmd.exe', 120000)
      if (arm.startsWith('bun')) await until('the copy is ready', () => ready(o), 180000); else await sleep(20000)
      await sleep(2000); await o.quit(); await o.stopDaemons()
      for (const step of ['several come back', 'several come back', 'after a restart']) {
        if (step === 'after a restart') { if (DEFENDER) { ps('Set-MpPreference -DisableRealtimeMonitoring $true; Start-Sleep 3; Set-MpPreference -DisableRealtimeMonitoring $false; Start-Sleep 5'); need(protection() === 'True', 'protection did not come back') } script('purge.ps1') }
        await realStart(o, arm, step, COUNT); await sleep(2000); need(!(await o.quit()).forced, 'the app had to be killed'); await o.stopDaemons()
      }
      await o.open(); for (const t of (await o.rpc('terminal.list', {})).terminals) await o.rpc('terminal.close', { terminal: t.handle })
      await sleep(2000); await o.quit(); await o.stopDaemons().catch(() => {})
      for (let k = 0; k < 2; k++) { await realStart(o, arm, 'nothing open'); for (const t of (await o.rpc('terminal.list', {})).terminals) await o.rpc('terminal.close', { terminal: t.handle }); await sleep(2000); await o.quit(); await o.stopDaemons().catch(() => {}) }
    })
    o.destroy(); await sleep(500)
    for (const d of [profileDir(o), o.ud]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  }
}
// Why a start after a restart is later with the Bun copy: the same start without its check, with the two files read in turn, and with Defender told to leave the two files alone.
const cause = async () => {
  const ARMS = ['node', 'bun', 'bunskip', 'bunseq', 'bunexcl', 'node2'], N = TRIAL ? 1 : 5, sum = L.sha(RUNTIME)
  need(protection() === (DEFENDER ? 'True' : 'False'), 'Defender is not in the wanted state')
  for (let i = 0; i < N; i++) for (const arm of rotate(ARMS, i + ROUND)) {
    const o = new Orca(newProfile(kindOf(arm), { terminalWindowsShell: 'cmd.exe' })); let out = []
    await check(`cause ${i} ${arm}`, async () => {
      await o.open(); for (let k = 0; k < 5; k++) await o.create('cmd.exe', 120000)
      if (arm.startsWith('bun')) await until('the copy is ready', () => ready(o), 180000); else await sleep(20000)
      await sleep(2000); await o.quit(); await o.stopDaemons()
      await realStart(o, arm, 'several come back', 5, sum); await sleep(2000); need(!(await o.quit()).forced, 'the app had to be killed'); await o.stopDaemons()
      if (arm === 'bunexcl') { out = [RUNTIME, ...fs.readdirSync(profileDir(o), { recursive: true }).filter((f) => /orca-runtime.*\.exe$/i.test(f)).map((f) => join(profileDir(o), f))]; need(out.length === 2, j(out)); for (const f of out) ps(`Add-MpPreference -ExclusionPath '${f}'`) }
      if (DEFENDER) { ps('Set-MpPreference -DisableRealtimeMonitoring $true; Start-Sleep 3; Set-MpPreference -DisableRealtimeMonitoring $false; Start-Sleep 5'); need(protection() === 'True', 'protection did not come back') }
      script('purge.ps1')
      await realStart(o, arm, 'after a restart', 5, sum); await sleep(2000); await o.quit(); await o.stopDaemons()
    })
    for (const f of out) ps(`Remove-MpPreference -ExclusionPath '${f}'`)
    o.destroy(); await sleep(500)
    for (const d of [profileDir(o), o.ud]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  }
}
// One recorded start of each kind after a restart: who reads which file, which opens wait, and when.
const restarttrace = async () => {
  for (let i = 0; i < 3; i++) for (const arm of rotate(['node', 'bun'], i)) {
    const o = new Orca(newProfile(kindOf(arm), { terminalWindowsShell: 'cmd.exe' }))
    await check(`restart trace ${i} ${arm}`, async () => {
      await o.open(); for (let k = 0; k < 5; k++) await o.create('cmd.exe', 120000)
      if (arm === 'bun') await until('the copy is ready', () => ready(o), 180000); else await sleep(20000)
      await sleep(2000); await o.quit(); await o.stopDaemons()
      await realStart(o, arm, 'several come back', 5); await sleep(2000); await o.quit(); await o.stopDaemons()
      if (DEFENDER) { ps('Set-MpPreference -DisableRealtimeMonitoring $true; Start-Sleep 3; Set-MpPreference -DisableRealtimeMonitoring $false; Start-Sleep 5'); need(protection() === 'True', 'protection did not come back') }
      // The first restart of each kind is not recorded, so the recording's own cost can be seen.
      script('purge.ps1'); const t = i ? await tracer(`${arm}${i}`) : null, cpu = () => Number(ps('(Get-Process MsMpEng).TotalProcessorTime.TotalMilliseconds')), c = cpu()
      try { await realStart(o, arm, 'after a restart', 5) } finally { t?.end() }
      const v = rows.real.at(-1); say('DEFENDER CPU ms', arm, Math.round(cpu() - c), 'recorded', !!t)
      if (t) { const l = await t.report(o.runningAt, o.runningAt + v.first + 500); fs.writeFileSync(join(OUT, `restart-${i}-${arm}.txt`), [j(v, 5000), ...l].join('\n')); say('TRACED', i, arm, l.length, 'lines') }
      await o.quit(); await o.stopDaemons()
    })
    o.destroy(); await sleep(500)
    for (const d of [profileDir(o), o.ud]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  }
}
const start = async () => {
  const ARMS = ['node', 'bun', 'bunonce', 'node2'], N = TRIAL ? 1 : 5
  say('protection', protection())
  need(protection() === (DEFENDER ? 'True' : 'False'), 'Defender is not in the wanted state')
  for (const arm of ['node', 'bun']) {
    const o = new Orca(newProfile(arm))
    await check(`warm-up of the machine ${arm}`, async () => { await o.open(); await o.create('powershell.exe', 120000); right(o, arm); await o.quit(); await o.stopDaemons() })
    o.destroy(); await sleep(500)
    fs.rmSync(profileDir(o), { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  }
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

// ---- why: uncounted. Which way of hashing takes the wait out of the first terminal, with both checks kept
const why = async () => {
  need(protection() === (DEFENDER ? 'True' : 'False'), 'Defender is not in the wanted state')
  for (const arm of ['node', 'bun']) { const o = new Orca(newProfile(arm)); await check(`warm-up ${arm}`, async () => { await o.open(); await o.create('powershell.exe', 120000); right(o, arm); await o.quit(); await o.stopDaemons() }); o.destroy(); await sleep(500) }
  const ARMS = ['node', 'bun', 'bunbig', 'bunworker', 'bunpar', 'bunearly']
  for (let i = 0; i < 3; i++) for (const arm of rotate(ARMS, i * 2 + ROUND)) {
    const o = new Orca(newProfile(kindOf(arm)))
    await check(`round ${i} ${arm}`, async () => {
      for (const step of ['new profile', 'warm-up', 'next start', 'next start']) await oneStart(o, arm, step)
      if (DEFENDER) ps('Set-MpPreference -DisableRealtimeMonitoring $true; Start-Sleep 3; Set-MpPreference -DisableRealtimeMonitoring $false; Start-Sleep 5')
      script('purge.ps1'); await oneStart(o, arm, 'after a restart')
    })
    o.destroy(); await sleep(500)
    for (const d of [profileDir(o), o.ud]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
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

// ---- stall: does a key stay undrawn beside 10 MB/s, and where does it wait
const stall = async () => {
  const KEYS = TRIAL ? 30 : 300, SESSIONS = TRIAL ? 1 : 6
  for (let s = 0; s < SESSIONS; s++) for (const arm of rotate(['node', 'bun', 'node2', 'bun2'], s + ROUND)) {
    const o = new Orca(newProfile(kindOf(arm), { terminalWindowsShell: 'cmd.exe', terminalGpuAcceleration: 'off', sidebarSectionsIntro: 'dismissed', uiLanguage: 'en' }))
    await check(`stall ${s} ${arm}`, async () => {
      await o.open()
      await o.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(1500, 950); w.show() })
      const u = ui(o), row = u.p.locator('[role=option][data-worktree-id]').first()
      await row.waitFor({ timeout: 30000 }); await sleep(1500); await u.clear(); await row.click(); await sleep(2500); await u.clear()
      while ((await u.tabs().count()) < 2) { const n = await u.tabs().count(); await u.p.keyboard.press('Control+t'); await until('tab', async () => (await u.tabs().count()) > n); await sleep(1500) }
      await u.pick(0); await u.see(/>\s*$/m); const d = right(o, arm)
      const handles = (await o.rpc('terminal.list', {})).terminals.map((t) => t.handle)
      const f = join(LAB, `stall-${arm}-${s}`)
      await u.pick(1); await u.type(`node ${join(import.meta.dirname, 'paced.cjs')} 10 ${f}`); await sleep(3000)
      await u.pick(0); await u.type('cls'); await sleep(500)
      const sent = () => Number(fs.readFileSync(f, 'utf8') || 0), a = sent(), t0 = Date.now(), ms = [], stalls = []
      const held = async () => Promise.all(handles.map(async (h) => { const at = Date.now(); const text = await new Term(o, h, 'cmd.exe').text().catch((e) => e.message); return [(text.match(/x/g) ?? []).length, Date.now() - at] }))
      for (let i = 0; i < KEYS; i++) {
        if (i && i % 100 === 0) { await u.p.keyboard.press('Escape'); await sleep(500) }
        await u.p.evaluate(() => {
          const r = [...document.querySelectorAll('.xterm-rows')].find((x) => x.checkVisibility() && x.offsetParent)
          const k = (globalThis.__k = { t: 0, v: 0, muts: 0, before: r.innerText.trimEnd().length })
          addEventListener('keydown', () => (k.t = performance.now()), { capture: true, once: true })
          k.o = new MutationObserver(() => { k.muts++; if (k.t && !k.v) { k.v = performance.now() - k.t } }); k.o.observe(r, { childList: true, subtree: true, characterData: true }); k.r = r
        })
        await sleep(20); const flood0 = sent(), at = Date.now(); await u.p.keyboard.press('x')
        const look = () => u.p.evaluate(() => { const k = globalThis.__k; return { v: k.v, t: k.t > 0, muts: k.muts, grew: k.r.innerText.trimEnd().length - k.before, same: k.r.isConnected && k.r.checkVisibility() } })
        let v = await look(), notes = []
        while (!v.v && Date.now() - at < 30000) {
          await sleep(15); v = await look()
          if (!v.v && Date.now() - at > 1000 && notes.length < 12) notes.push({ after: Date.now() - at, ...v, floodMB: (sent() - flood0) / 1e6, runtimeHolds: await held(), cpu: ps(`Get-Process -Id ${d.pid},${o.main} | % { "$($_.Id)=$([math]::Round($_.CPU,2))" }`) })
        }
        await u.p.evaluate(() => globalThis.__k.o.disconnect())
        ms.push(v.v ? Math.round(v.v * 10) / 10 : -1)
        if (notes.length || !v.v) { const e = { key: i, ms: ms.at(-1), end: v, notes }; stalls.push(e); say('STALL', s, arm, 'daemon', d.pid, 'app', o.main, j(e, 6000)); await u.p.screenshot({ path: join(OUT, `stall-${s}-${arm}-${i}.png`), timeout: 8000 }).catch(() => {}) }
        await sleep(70)
      }
      const r = { arm, session: s, runner: ROUND, rate: (sent() - a) / 1e6 / ((Date.now() - t0) / 1000), ms, stalls }
      keep('stall', r); say(arm, 'p50', L.quantile(ms, 0.5), 'p95', L.quantile(ms, 0.95), 'max', Math.max(...ms), 'rate', r.rate.toFixed(1), 'stalls', stalls.length)
      await u.p.keyboard.press('Escape'); await u.pick(1); await u.p.keyboard.press('Control+c'); await sleep(1000)
      await o.quit(); await o.stopDaemons()
      return { stalls: stalls.length }
    })
    o.destroy(); await sleep(1500)
  }
}

// ---- hunt: does a start ever leave a visible prompt without a live daemon, and why
const events = (since) => ps(`$t=[DateTimeOffset]::FromUnixTimeMilliseconds(${since}).LocalDateTime; @(Get-WinEvent -FilterHashtable @{LogName='Application';ProviderName='Application Error','Microsoft-Windows-ProcessExitMonitor';StartTime=$t} -EA SilentlyContinue) + @(Get-WinEvent -FilterHashtable @{LogName='Microsoft-Windows-Windows Defender/Operational';Id=1116,1117,1121;StartTime=$t} -EA SilentlyContinue) | % { "$($_.TimeCreated.ToString('HH:mm:ss.fff')) $($_.ProviderName) $($_.Id) $($_.Message)" }`)
// Failures made on purpose: each must be caught, kept and name its own cause, or the hunt proves nothing.
const PROVOKED = {
  'no daemon can start': { arms: ['bun', 'node'], before: (o) => fs.writeFileSync(join(o.ud, 'daemon'), 'x'), want: /STARTUP FAILED/, inApp: 1 },
  'daemon ended': { arms: ['bun', 'node'], after: (o, d) => L.kill(d.pid), want: /Daemon process \d+ exited|Daemon process died/ },
  'daemon crashed': { arms: ['bun', 'node'], after: (o, d) => ps(`Add-Type 'using System; using System.Runtime.InteropServices; public class X { [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint a, bool b, int p); [DllImport("kernel32.dll")] public static extern IntPtr CreateRemoteThread(IntPtr h, IntPtr a, IntPtr s, IntPtr f, IntPtr q, uint c, IntPtr t); }'; [X]::CreateRemoteThread([X]::OpenProcess(0x1F0FFF, $false, ${d.pid}), 0, 0, [IntPtr]16, 0, 0, 0)`), want: /Daemon process \d+ exited|Daemon process died/, events: 1 },
  'bun cannot start': { arms: ['bun'], before: (o) => { const d = join(profileDir(o), L.appVersion(), 'bun-aot'); fs.mkdirSync(d, { recursive: true }); const r = spawnSync('icacls.exe', [d, '/deny', 'Everyone:(OI)(CI)(X)'], { encoding: 'utf8' }); need(r.status === 0, r.stdout) }, want: /Bun AOT launch failed/ }
}
const hunt = async () => {
  const plan = process.env.CASE === 'provoke' ? Object.entries(PROVOKED).flatMap(([name, x]) => x.arms.map((arm) => ({ name, arm, ...x }))) : null
  const DUMPS = join(OUT, 'dumps'); fs.mkdirSync(DUMPS, { recursive: true })
  for (const n of ['orca-runtime.exe', 'Orca.exe', 'orca-terminal-host.exe']) ps(`$k='HKLM:\\SOFTWARE\\Microsoft\\Windows\\Windows Error Reporting\\LocalDumps\\${n}'; New-Item $k -Force | Out-Null; Set-ItemProperty $k DumpFolder '${DUMPS}'; Set-ItemProperty $k DumpType 1 -Type DWord`)
  // Bun ends itself after a crash, so Windows makes no crash event; this records who ended the daemon, with what code, and keeps a dump.
  for (const [n, mode] of [[`orca-runtime-${L.sha(RUNTIME).slice(0, 16)}.exe`, 6], ['Orca.exe', 4]]) ps(`$a='HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion'; $i="$a\\Image File Execution Options\\${n}"; New-Item $i -Force | Out-Null; Set-ItemProperty $i GlobalFlag 0x200 -Type DWord; $k="$a\\SilentProcessExit\\${n}"; New-Item $k -Force | Out-Null; Set-ItemProperty $k ReportingMode ${mode} -Type DWord; Set-ItemProperty $k LocalDumpFolder '${DUMPS}'; Set-ItemProperty $k DumpType 2 -Type DWord`)
  const stop = Date.now() + (TRIAL ? 6 : 145) * 60000
  for (let s = 0; plan ? s < plan.length : Date.now() < stop && s < (TRIAL ? 2 : 1e4); s++) for (const arm of plan ? [plan[s].arm] : rotate(['bun', 'node'], s + ROUND)) {
    const bad = plan?.[s]
    const from = Date.now(), o = new Orca(newProfile(arm, { terminalWindowsShell: 'cmd.exe', terminalGpuAcceleration: 'off', sidebarSectionsIntro: 'dismissed', uiLanguage: 'en' }))
    const at = () => Date.now() - from, dir = join(o.ud, 'daemon'), line = []
    const list = () => { try { return fs.readdirSync(dir).filter((f) => !/^history/.test(f)).toSorted() } catch { return ['(no folder)'] } }
    let last = ''
    const watch = setInterval(() => { const now = list().join(' '); if (now !== last) line.push([at(), (last = now)]) }, 25)
    const r = { arm, session: s, runner: ROUND, step: 'open', ...(bad && { provoked: bad.name }) }
    try {
      bad?.before?.(o)
      await o.open(); r.opened = at()
      await o.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(1500, 950); w.show() })
      const u = ui(o), row = u.p.locator('[role=option][data-worktree-id]').first()
      r.step = 'tabs'
      await row.waitFor({ timeout: 30000 }); await sleep(1500); await u.clear(); await row.click(); await sleep(2500); await u.clear()
      while ((await u.tabs().count()) < 2) { const n = await u.tabs().count(); await u.p.keyboard.press('Control+t'); await until('tab', async () => (await u.tabs().count()) > n); await sleep(1500) }
      await u.pick(0); await u.see(/>\s*$/m); r.prompt = at(); r.step = 'daemon'
      const look = () => { const all = procs(); try { return o.daemon(all) } catch (e) { return { missing: e.message, records: o.records().map((x) => [x.file, x.pid]), procs: all.filter((p) => /orca|^(cmd|conhost|openconsole)\.exe$/i.test(p.name)).map((p) => [p.pid, p.ppid, p.name, (p.cmd ?? '').slice(0, 120)]) } } }
      if (bad?.after) { r.ended = o.daemon().pid; r.endedBorn = procs().find((p) => p.pid === r.ended).born; bad.after(o, { pid: r.ended }); await sleep(1500) }
      let d = look(); r.daemon = d.missing ? null : { pid: d.pid, kind: d.kind, readyMs: d.readyMs, live: d.live }
      if (d.missing) {
        r.looks = [[at(), d]]; await u.p.screenshot({ path: join(OUT, `hunt-${s}-${arm}.png`), timeout: 8000 }).catch(() => {})
        for (const wait of bad ? [1000, 5000] : [300, 700, 2000, 5000, 20000, 60000]) { await sleep(wait); r.looks.push([at(), look()]) }
      } else if (process.env.CASE === 'load') {
        // The failed session's own script from here on: 10 MB/s in the other tab while keys are typed.
        r.step = 'load'; const f = join(LAB, `hunt-${s}-${arm}`), sent = () => { try { return Number(fs.readFileSync(f, 'utf8') || 0) } catch { return 0 } }
        await u.pick(1); await u.type(`node ${join(import.meta.dirname, 'paced.cjs')} 10 ${f}`); await sleep(3000); await u.pick(0); await u.type('cls'); await sleep(500)
        const a = sent(), t = Date.now(); r.ms = []
        for (let i = 0; i < 60; i++) {
          await u.p.evaluate(() => { const r = [...document.querySelectorAll('.xterm-rows')].find((x) => x.checkVisibility() && x.offsetParent), k = (globalThis.__k = { t: 0, v: 0 }); addEventListener('keydown', () => (k.t = performance.now()), { capture: true, once: true }); k.o = new MutationObserver(() => { if (k.t && !k.v) k.v = performance.now() - k.t }); k.o.observe(r, { childList: true, subtree: true, characterData: true }) })
          await u.p.keyboard.press('x'); let v = 0
          for (const end = Date.now() + 30000; !v && Date.now() < end; ) { await sleep(15); v = await u.p.evaluate(() => globalThis.__k.v) }
          await u.p.evaluate(() => globalThis.__k.o.disconnect()); r.ms.push(v ? Math.round(v * 10) / 10 : -1); await sleep(70)
        }
        r.rate = Math.round(((sent() - a) / 1e6 / ((Date.now() - t) / 1000)) * 10) / 10; r.slowest = Math.max(...r.ms); if (r.ms.includes(-1)) r.undrawn = r.ms.filter((x) => x < 0).length
        need(r.rate > 5, `the output did not run: ${r.rate} MB/s`)
        const e = look(); if (e.pid !== d.pid) r.changed = e
        await u.p.keyboard.press('Escape'); await u.pick(1); await u.p.keyboard.press('Control+c'); await sleep(1000)
      } else { await sleep(3000); const e = look(); if (e.pid !== d.pid) r.changed = e }
      r.step = 'end'
    } catch (e) { r.error = String(e.stack ?? e).slice(0, 1500); await o.page?.screenshot({ path: join(OUT, `hunt-${s}-${arm}.png`), timeout: 8000 }).catch(() => {}) }
    try {
      Object.assign(r, L.shellChains(procs(), o.main, o.ud.toLowerCase()))
      r.warned = await o.page.getByText('New terminals end when Orca quits').first().isVisible().catch(() => null)
    } catch (e) { r.inAppError = e.message }
    const good = !r.warned && !r.undrawn && !r.inApp && !r.inAppError && r.step === 'end' && r.daemon?.kind === arm && r.daemon.live === 1 && !r.changed && !markers(o).length
    try {
    r.failedLines = o.log.split('\n').filter((l) => /STARTUP FAILED|Bun AOT launch failed|crashed|exited|respawning|not answering/i.test(l)).slice(0, 12)
    r.good = good && !r.failedLines.length
    if (!r.good) {
      r.line = line; r.markers = markers(o); r.events = events(from).slice(0, 6000)
      const save = join(OUT, `hunt-${ROUND}-${s}-${arm}`); fs.mkdirSync(save, { recursive: true }); fs.writeFileSync(join(save, 'app.log'), o.log)
      for (const d of ['logs', 'daemon', 'runtime']) try { fs.cpSync(join(o.ud, d), join(save, d), { recursive: true, filter: (f) => !/token|history/i.test(f) && (fs.statSync(f).isDirectory() || fs.statSync(f).size < 5e6) }) } catch (e) { r.saveError = e.message }
    }
    if (bad) {
      const save = join(OUT, `hunt-${ROUND}-${s}-${arm}`), has = (f) => fs.existsSync(join(save, f))
      r.proof = { caught: !r.good, cause: has('app.log') && bad.want.test(fs.readFileSync(join(save, 'app.log'), 'utf8')), appLog: has('app.log'), daemonLog: has('logs/daemon.log'), runFiles: has('daemon') && fs.statSync(join(save, 'daemon')).isDirectory() ? fs.readdirSync(join(save, 'daemon')) : [], timeline: r.line?.length, inApp: r.inApp, warned: r.warned, chains: r.chains, crashEvent: bad.after ? L.ownExits(r.events ?? '', profileDir(o).split('\\').at(-1), r.endedBorn) : [], dumps: fs.readdirSync(DUMPS) }
      r.good = r.proof.caught && r.proof.cause && (!bad.inApp || (r.warned && r.inApp > 0)) && (!bad.events || r.proof.crashEvent.length > 0)
      say('PROOF', bad.name, arm, r.good ? 'caught and explained' : 'NOT PROVEN', j(r.proof))
    }
    } catch (e) { r.scriptError = String(e.stack ?? e).slice(0, 1200); r.good = false }
    clearInterval(watch); keep('hunt', r)
    say(r.good ? 'ok' : 'NOT GOOD', s, arm, j(r.good ? { opened: r.opened, prompt: r.prompt, readyMs: r.daemon?.readyMs, rate: r.rate, slowest: r.slowest } : r, 6000))
    r.good ? L.tally.good++ : L.tally.bad++
    if (r.good && !bad) for (const f of fs.readdirSync(DUMPS)) fs.rmSync(join(DUMPS, f), { recursive: true, force: true })
    try { await o.quit(); await o.stopDaemons() } catch (e) { say('stop', s, arm, e.message.slice(0, 800)); keep('stopFaults', { arm, session: s, error: e.message.slice(0, 800) }) }
    o.destroy(); await sleep(500)
    for (const d of [profileDir(o), o.ud]) try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }) } catch (e) { say('left', e.message) }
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
  script('trace.ps1', ['-Mode', 'start', '-Dir', dir])
  return {
    end: () => script('trace.ps1', ['-Mode', 'end', '-Dir', dir]),
    report: async (from, to) => { const r = script('trace.ps1', ['-Mode', 'read', '-Dir', dir, '-From', String(from), '-To', String(to)]); fs.rmSync(dir, { recursive: true, force: true }); return r.split(/\r?\n/).filter(Boolean) }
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
        try { await o.openTimed(HOOK.replace('MEMO', 'null').replace('MODE', "''")); a = await o.create('powershell.exe', 120000); m = await o.ev('globalThis.__lab') } finally { t.end() }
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
// ---- the fix branch's own build. fixfirst: uncounted trial, does every step do what it should. warm: what the first Bun start on a prepared copy waits for
const bunDir = (o) => join(profileDir(o), L.appVersion(), 'bun-aot')
const ready = (o) => fs.existsSync(join(bunDir(o), 'ready-for'))
const timed = async (o, mode = '') => {
  await o.openTimed(HOOK.replace('MEMO', 'null').replace('MODE', () => JSON.stringify(mode)))
  const t = await o.create('cmd.exe', 120000), { marks, late } = await o.ev('globalThis.__lab'), at = Object.fromEntries(marks.toReversed().map(([n, k]) => [k, Math.round(n - o.runningAt)])), d = o.daemon()
  return { t, d, v: { threads: o.threads, answers: o.answersAt - o.runningAt, kind: d.kind, pid: d.pid, live: d.live, total: t.askedAt + t.promptMs - o.runningAt, asked: t.promptMs, spawnCall: at.spawned - at.spawn, lookedAt: late && Math.round(late - o.runningAt), marks: at } }
}
const stop = async (o) => { need(!(await o.quit()).forced, 'the app had to be killed'); await o.stopDaemons() }
const said = (o) => o.log.split('\n').filter((l) => /\[daemon\]/.test(l)).slice(-8)
const fixfirst = async () => {
  need(protection() === (DEFENDER ? 'True' : 'False'), 'Defender is not in the wanted state')
  const o = new Orca(newProfile('bun')), log = (step, v) => { keep('fixfirst', { step, ...v }); say(step, j(v, 3000)) }
  const is = (v, kind) => need(v.kind === kind && v.live === 1, `wanted ${kind}: ${j(v)} ${j(said(o), 2500)}`)
  // A failed case must not leave its app open for the next one.
  const check = (name, run) => L.check(name, async () => { try { return await run() } finally { if (o.main && L.alive(o.main)) { await o.quit().catch(() => {}); await o.stopDaemons().catch((e) => say(e.message)) } } })
  await check('new profile: Node, and the copy is made meanwhile', async () => {
    const { t, v } = await timed(o); await o.ev(`globalThis.__d = process.getBuiltinModule('node:perf_hooks').monitorEventLoopDelay({ resolution: 5 }); __d.enable()`)
    log('new profile', v); is(v, 'node')
    const a = Date.now(); let slowest = 0
    await until('the copy is ready', async () => { const b = Date.now(); await t.answers(); slowest = Math.max(slowest, Date.now() - b); return ready(o) }, 180000, 50)
    log('copy made', { afterFirstTerminalMs: Date.now() - a, slowestAnswer: slowest, mainBlockedMs: await o.ev('Math.round(__d.max / 1e6)'), files: fs.readdirSync(bunDir(o)), said: said(o) })
    is(o.daemon(), 'node'); need(!(await o.quit()).forced, 'killed')
    await o.open(); const d = o.daemon(), back = await o.find(t) // The app moves a running daemon to the wanted runtime at its start; terminals live in the host and must survive that.
    log('reopened', { kind: d.kind, samePid: d.pid === v.pid, terminalKept: !!back, said: said(o) }); is(d, 'bun'); await stop(o)
  })
  await check('next daemon start: Bun', async () => { const { v } = await timed(o); log('next start', v); is(v, 'bun'); await stop(o) })
  await check('after a restart', async () => {
    if (DEFENDER) { ps('Set-MpPreference -DisableRealtimeMonitoring $true; Start-Sleep 3; Set-MpPreference -DisableRealtimeMonitoring $false; Start-Sleep 5'); need(protection() === 'True', 'protection did not come back') }
    script('purge.ps1'); const { v } = await timed(o); log('after a restart', { ...v, said: said(o) }); need(v.live === 1, j(v)); await stop(o)
  })
  await check('no time to wait: Node this time', async () => { const { v } = await timed(o, 'nowait'); log('no wait', { ...v, said: said(o) }); is(v, 'node'); await stop(o) })
  await check('a changed copy never runs, and is made again', async () => {
    const f = join(bunDir(o), fs.readdirSync(bunDir(o)).find((x) => x.endsWith('.exe'))), s = fs.statSync(f), sha = L.sha(f), fd = fs.openSync(f, 'r+'), b = Buffer.alloc(1)
    fs.readSync(fd, b, 0, 1, 9e7); b[0] ^= 1; fs.writeSync(fd, b, 0, 1, 9e7); fs.closeSync(fd); fs.utimesSync(f, s.atime, s.mtime); need(L.sha(f) !== sha, 'not changed')
    const { v } = await timed(o); log('changed copy', { ...v, said: said(o) }); is(v, 'node')
    await until('the copy is ready again', () => ready(o), 180000); need(L.sha(f) === sha, 'the copy is still changed'); await stop(o)
    const n = await timed(o); log('after that', n.v); is(n.v, 'bun'); await stop(o)
  })
  await check('app ended while the copy is made', async () => {
    fs.rmSync(bunDir(o), { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
    await o.open(); await o.create('cmd.exe', 120000); const up = () => fs.readdirSync(join(bunDir(o), '..')).filter((x) => x.startsWith('.staging'))
    await until('the copy has begun', () => up().some((x) => fs.existsSync(join(bunDir(o), '..', x, 'copy.exe'))), 60000, 20); L.kill(o.main); await until('app gone', () => !L.alive(o.main)); const left = up()
    o.app?.close().catch(() => {}); o.app = null; await o.stopDaemons()
    const { v } = await timed(o); is(v, 'node'); await until('the copy is ready', () => ready(o), 180000); log('interrupted', { ...v, leftAtKill: left, leftNow: up() }); await stop(o)
    const n = await timed(o); is(n.v, 'bun'); await stop(o)
  })
  need(!markers(o).some((m) => /windows-daemon/.test(m)), `marker ${j(markers(o))}`); o.destroy()
}
const warm = async () => {
  say('protection', protection())
  const MODES = ['clean', 'host left']
  for (let i = 0; i < (TRIAL ? 4 : 8); i++) for (const arm of rotate(['bun', 'node'], i)) {
    const how = MODES[(i + ROUND) % 2], o = new Orca(newProfile(arm))
    await check(`warm ${i} ${arm} ${how}`, async () => {
      const one = await timed(o); if (arm === 'bun') await until('the copy is ready', () => ready(o), 180000); else await sleep(25000)
      need(!(await o.quit()).forced, 'killed')
      let hosts = []
      if (how === 'clean') await o.stopDaemons(); else { L.kill(one.d.pid); await sleep(1500); hosts = o.hosts().map((p) => p.pid) }
      for (const step of ['first', 'second']) {
        const tr = await tracer(`${arm}${i}${step}`); let r
        try { r = await timed(o) } finally { tr.end() }
        const all = procs(), shell = L.tree(all, o.hosts(all)[0]?.pid).map((p) => [p.name, Math.round(p.born - r.t.askedAt), (p.cmd ?? '').slice(0, 80)])
        const readyAt = o.runningAt + r.v.marks.ready, from = Math.min(readyAt, r.t.askedAt) - 50, to = r.t.askedAt + r.t.promptMs
        const v = { i, arm, how, step, hostsLeft: hosts.length, hostKept: o.hosts(all).some((p) => hosts.includes(p.pid)), ...r.v, askedAfterReady: r.t.askedAt - readyAt, shell }
        keep('warm', v); say(j(v, 2500))
        const l = await tr.report(from, to); fs.writeFileSync(join(OUT, `warm-${ROUND}-${i}-${arm}-${step}.txt`), [j(v, 4000), `ready=${Math.round(readyAt - from)} asked=${Math.round(r.t.askedAt - from)} prompt=${Math.round(to - from)}`, ...l].join('\n'))
        need(r.v.kind === kindOf(arm), `wanted ${arm}: ${r.v.kind} ${j(said(o), 2000)}`); await stop(o); hosts = []
      }
    })
    o.destroy(); await sleep(500)
    for (const d of [profileDir(o), o.ud]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  }
}
const which = process.argv[2] === 'huntload' ? ((process.env.CASE = 'load'), 'hunt') : process.argv[2] === 'provoke' ? ((process.env.CASE = 'provoke'), 'hunt') : process.argv[2]
const r = L.install(process.env.SETUP)
need(r.exit === 0, j(r))
say('installed', j(r), 'runtime', fs.statSync(RUNTIME).size, L.sha(RUNTIME), j([L.signature(L.EXE), L.signature(RUNTIME)]))
await check(`${which} ran to its end`, () => ({ fixfirst, warm, start, why, real, cause, restarttrace, memory, typing, stall, hunt, disk, trace })[which]())
say(`RESULT ${which} good=${L.tally.good} bad=${L.tally.bad}`)
process.exit(L.tally.bad ? 1 : 0)
