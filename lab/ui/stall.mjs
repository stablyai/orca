/* oxlint-disable eslint/curly, eslint/no-unused-vars, eslint/max-lines -- throwaway lab script, never merged */
/* Does a flood of output ever stop for good? One setup (MODE) on one new host, no memory limit. */
import fs from 'node:fs'
import { spawnSync, execFileSync } from 'node:child_process'
import { bunMode, daemonMode, OUT, UD, HOME, log, step, start, quit, api, rpc, until, must, sleep, hx, hostUp, sshWorks, drop, hostState, slots, policy, serveRelease, results } from './lib.mjs'
import * as ui from './ui.mjs'
const ON = { killSwitch: false, rolloutPercent: 0 }
const read = (label, n) => {
  hx('h1', 'sync', { user: 'root' })
  const r = spawnSync('docker', ['exec', '-u', 'root', 'h1', 'python3', '/tmp/smaps.py', 'tester|orca'], { encoding: 'utf8', maxBuffer: 1 << 27 })
  const v = JSON.parse(r.stdout); fs.writeFileSync(`${OUT}/smaps-${label}.json`, r.stdout)
  const s = hostState('h1'); n[label] = { server: [s.server, s.serverPid, s.serverMb], daemon: [s.daemon, s.daemonPid, s.daemonMb], cgMb: Math.round(v.cg['memory.current'] / 1048576), procs: v.procs.length }
}
await serveRelease(); hostUp('h1'); await until('ssh', () => sshWorks('h1'), 30000)
hx('h1', "sed -i '/ORCA_BROWSER/d' /etc/environment; rm -rf /usr/bin/chromium /usr/lib/chromium", { user: 'root' })
execFileSync('docker', ['cp', '../mem/smaps.py', 'h1:/tmp/smaps.py'])
policy({ ...(bunMode ? { [process.arch === 'arm64' ? 'linux-server-arm64' : 'linux-server']: ON } : {}), ...(daemonMode ? { 'linux-server-daemon': ON } : {}) })
const off = { contextualToursAutoEligible: false, contextualToursSeenIds: ['workspace-board', 'browser', 'browser-extensions', 'tasks', 'automations', 'workspace-creation'], browserImportHintHidden: true, worktreeCardsIntroNoticeSeen: true }
fs.writeFileSync(`${UD}/orca-data.json`, JSON.stringify({ settings: { uiLanguage: 'en', defaultTuiAgent: 'blank', terminalGpuAcceleration: 'off', sidebarSectionsIntro: 'dismissed', experimentalBunAotRuntime: true, telemetry: { optedIn: false, installId: '00000000-0000-4000-8000-000000000000', existedBeforeTelemetryRelease: false } }, onboarding: { flowVersion: 4, closedAt: 1, outcome: 'completed', lastCompletedStep: 5 }, ui: off, repos: [] }))
const want = bunMode ? 'bun' : 'node', wantD = daemonMode ? 'bun' : 'node'
const right = () => { const s = hostState('h1'); must(s.server === want && s.daemon === wantD, `${s.server}/${s.daemon}`); return s }
const F = { fatal: true }
const answers = () => until('the host answers', () => rpc(ui.id('h1'), 'status.get', {}, 5000), 180000, 500)
const output = async () => { const t = Date.now(); await ui.run('h1', 'seq 1 1000000', 60000); return Date.now() - t }
const calls = async (k = 60) => { const o = []; for (let i = 0; i < k; i++) { const t = performance.now(); await rpc(ui.id('h1'), i % 2 ? 'worktree.list' : 'status.get', {}, 60000); o.push(performance.now() - t) } o.sort((a, b) => a - b); return Math.round(o[Math.floor(k * .95)] * 10) / 10 }
const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1]
await step('setup', async (n) => {
  await start(); await sleep(4000); await ui.clear(); await ui.addHost('h1'); n.connectMs = await ui.connect('h1')
  await ui.addProject('h1', '/home/tester/demo', 'git'); await ui.clear()
  if (bunMode) { await until('the Bun slot', () => / bun/.test(slots('h1')), 300000, 2000); await sleep(8000); await ui.disconnect('h1'); n.switchMs = await ui.connect('h1') }
  await sleep(3000); let s = hostState('h1')
  if (s.daemon !== 'none' && s.daemon !== wantD) { hx('h1', 'pkill -HUP -f "[s]hell-ready/bash/rcfile"', { ok: false }); await sleep(3000) }
  // A restart of the host gives every setup the same fresh server and daemon.
  // The app never turns the Bun daemon on for arm64 hosts, so there the study writes the host's switch file itself.
  if (daemonMode && process.arch === 'arm64') hx('h1', `printf '{"schemaVersion":1,"enabled":true}\\n' > ~/.orca-remote/orcad-bun-daemon.json`)
  if (daemonMode) { await until('the daemon switch on the host', () => /true|"on"|1/.test(hx('h1', 'cat ~/.orca-remote/orcad-bun-daemon.json', { ok: false })), 60000, 1000); await sleep(3000) }
  // Empty page cache, or program pages read before the restart are charged to nobody and look free.
  spawnSync('docker', ['stop', '-t', '5', 'h1']); spawnSync('bash', ['-c', 'sync; echo 3 | sudo tee /proc/sys/vm/drop_caches']); spawnSync('docker', ['start', 'h1']); await until('ssh', () => sshWorks('h1'), 60000); execFileSync('docker', ['cp', '../mem/smaps.py', 'h1:/tmp/smaps.py'])
  await answers(); await ui.openWorkspace('main'); if (!(await ui.term().isVisible().catch(() => false))) await ui.newTerminal()
  while ((await ui.tabs().count()) < 3) await ui.newTerminal()
  await sleep(2000); n.shell = await ui.run('h1', 'true'); n.daemonFiles = hx('h1', 'cd ~/.orca-remote; tail -n 3 orcad-bun-daemon* | cut -c1-300', { ok: false }); s = right(); n.now = [s.server, s.daemon]
}, F)

await step('drop and kill, as in the memory runs', async (n) => {
  drop('h1', true); await sleep(20000); drop('h1', false); await answers(); await sleep(5000)
  const x = hostState('h1'); hx('h1', `kill -9 ${x.serverPid}`)
  await until('another server', () => { const y = hostState('h1'); return y.server !== 'none' && y.serverPid !== x.serverPid }, 120000, 500); await answers(); await sleep(10000); right()
}, F)
await step('floods', async (n) => {
  n.ms = []; n.stalls = []; const R = +(process.env.FLOODS ?? 150)
  for (let i = 0; i < R; i++) {
    const t = Date.now(), id = `f${i}x${t.toString(36)}`
    await ui.type(`seq 1 1000000; echo done-${id}-$((40+2))`)
    const ok = await ui.see(new RegExp(`done-${id}-42`), 45000).then(() => true, () => false)
    if (ok) { n.ms.push(Date.now() - t); if (i % 5 === 4) await calls(20); continue }
    const e = { i, last: (await ui.screen()).trim().split('\n').slice(-2) }; n.stalls.push(e)
    e.host = hx('h1', `for p in $(pgrep -x seq); do echo "seq $p $(cut -d' ' -f3 /proc/$p/stat) $(cat /proc/$p/wchan)"; done; ss -tnp 2>/dev/null | head -12; ps -eo pid,pcpu,stat,wchan:20,args | grep -E 'orcad|node|terminal-host' | grep -v grep | cut -c1-160`, { user: 'root', ok: false })
    // What the server itself holds, before anything touches the terminal: complete there means the end got lost on the way to the app.
    const held = async () => { const o = []; for (const t of (await rpc(ui.id('h1'), 'terminal.list', {}, 10000)).terminals ?? []) { const h = t.handle ?? t.terminal ?? t.id; const r = await rpc(ui.id('h1'), 'terminal.read', { terminal: h, screen: true }, 10000).catch((x) => ({ error: String(x.message).slice(0, 200) })); o.push([h, JSON.stringify(r).slice(-420)]) } return o }
    e.held = await held().catch((x) => String(x.message).slice(0, 200))
    e.app = fs.readFileSync(`${OUT}/app-1.log`, 'utf8').split('\n').slice(-25).map((l) => l.slice(0, 240))
    await sleep(15000); e.after60 = (await ui.screen()).trim().split('\n').at(-1)
    await ui.tabs().nth(0).click(); await sleep(2000); await ui.tabs().nth(2).click(); await sleep(3000); e.afterTabSwitch = (await ui.screen()).trim().split('\n').at(-1)
    e.recovered = await ui.see(new RegExp(`done-${id}-42`), 10000).then(() => true, () => false)
    if (!e.recovered) { await ui.type('', true); await sleep(3000); e.afterEnter = (await ui.screen()).trim().split('\n').at(-1); e.afterEnterScreen = (await ui.screen()).trim().split('\n').slice(-14); await sleep(15000); e.laterScreen = (await ui.screen()).trim().split('\n').slice(-6); e.heldLater = await held().catch((x) => String(x.message).slice(0, 200)); await ui.disconnect('h1').catch(() => {}); await ui.connect('h1').catch(() => {}); await sleep(5000); e.afterReconnect = (await ui.screen()).trim().split('\n').at(-1) }
    log('STALL', JSON.stringify(e))
    if (n.stalls.length >= 8) break
  }
  const a = [...n.ms].sort((x, y) => x - y); n.median = a[a.length >> 1]; n.max = a.at(-1); n.rounds = n.ms.length + n.stalls.length; n.ms = undefined
})
await quit().catch(() => {}); fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ mode: process.env.MODE, results })); spawnSync('docker', ['rm', '-f', 'h1']); process.exit(results.every((r) => r.ok) ? 0 : 1)
