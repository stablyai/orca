/* METHOD.md of lab/mem: one setup (MODE) on one new host. */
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
await step('idle', async (n) => { await sleep(120000); read('idle', n) }, F)
await step('work', async (n) => {
  n.outputMs = []; for (let i = 0; i < 3; i++) n.outputMs.push(await output())
  await ui.run('h1', 'cd ~/demo; for i in $(seq 40); do echo $i >> rows.txt; git status -s; done; git diff | head -50'); await calls()
  await sleep(10000); read('work10', n); await sleep(110000); read('work120', n)
}, F)
await step('network drop of 60 s', async (n) => {
  drop('h1', true); await sleep(60000); read('dropped', n); drop('h1', false); await answers(); await sleep(10000); read('drop10', n); await sleep(170000); read('drop180', n); right()
}, F)
await step('server killed', async (n) => {
  const s = hostState('h1'); hx('h1', `kill -9 ${s.serverPid}`)
  const v = spawnSync('docker', ['exec', '-u', 'root', 'h1', 'python3', '/tmp/smaps.py', 'tester|orca'], { encoding: 'utf8', maxBuffer: 1 << 27 }); fs.writeFileSync(`${OUT}/smaps-alone.json`, v.stdout)
  await until('another server', () => { const x = hostState('h1'); return x.server !== 'none' && x.serverPid !== s.serverPid }, 120000, 500)
  await answers(); await sleep(10000); read('kill10', n); await sleep(170000); read('kill180', n); right()
}, F)
await step('limits', async (n) => {
  await ui.type('true'); const s = right(); const round = async () => ({ out: await output(), call: await calls() })
  const three = async () => { const r = []; for (let i = 0; i < 3; i++) r.push(await round()); return { out: med(r.map((x) => x.out)), call: med(r.map((x) => x.call)) } }
  n.free = await three(); n.limits = []
  const ev = () => ({ oom: +/oom_kill (\d+)/.exec(hx('h1', 'cat /sys/fs/cgroup/memory.events', { user: 'root' }))?.[1], refault: +/workingset_refault_file (\d+)/.exec(hx('h1', 'cat /sys/fs/cgroup/memory.stat', { user: 'root' }))?.[1] })
  for (const mb of [640, 576, 512, 448, 416, 384, 352, 320, 288, 256, 240, 224, 208, 192, 176, 160, 144, 128, 112, 96]) {
    const r = { mb }; n.limits.push(r)
    try {
      const a = ev(); const u = spawnSync('docker', ['update', '--memory', `${mb}m`, '--memory-swap', `${mb}m`, 'h1'], { encoding: 'utf8' }); if (u.status) r.update = u.stderr.slice(0, 200)
      await sleep(3000); Object.assign(r, await three()); const b = ev(); r.oom = b.oom - a.oom; r.refaultMb = Math.round((b.refault - a.refault) / 256)
      const x = hostState('h1'); if (x.serverPid !== s.serverPid || x.daemonPid !== s.daemonPid) r.bad = 'a process is gone'
      else if (r.oom) r.bad = 'killed'
      else if (r.out > n.free.out * 1.5 && r.out > n.free.out + 300) r.bad = 'output slow'
      else if (r.call > n.free.call * 1.5 && r.call > n.free.call + 30) r.bad = 'calls slow'
    } catch (e) { r.bad = String(e.message).slice(0, 160) }
    log('limit', r)
    if (r.bad) break
  }
  n.needMb = n.limits.filter((r) => !r.bad).at(-1)?.mb ?? null
})
spawnSync('docker', ['update', '--memory', '4g', '--memory-swap', '4g', 'h1'])
await quit().catch(() => {}); fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ mode: process.env.MODE, results })); spawnSync('docker', ['rm', '-f', 'h1']); process.exit(results.every((r) => r.ok) ? 0 : 1)
