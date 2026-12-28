/* oxlint-disable eslint/curly, eslint/no-unused-vars, eslint/max-lines -- throwaway lab script, never merged */
/* METHOD.md of lab/mem, STARTS: one setup (MODE) on one new host, first start of a fresh copy and a later start. */
import fs from 'node:fs'
import { spawnSync, execFileSync } from 'node:child_process'
import { bunMode, daemonMode, OUT, UD, HOME, log, step, start, quit, api, rpc, until, must, sleep, hx, hostUp, sshWorks, drop, hostState, slots, policy, serveRelease, results } from './lib.mjs'
import * as ui from './ui.mjs'
const quiet = (ms) => sleep(process.env.TRIAL ? ms / 10 : ms)
const ON = { killSwitch: false, rolloutPercent: 0 }
const read = (label, n) => {
  hx('h1', 'sync', { user: 'root' })
  const r = spawnSync('docker', ['exec', '-u', 'root', 'h1', 'python3', '/tmp/smaps.py', 'tester|orca'], { encoding: 'utf8', maxBuffer: 1 << 27 })
  const v = JSON.parse(r.stdout); fs.writeFileSync(`${OUT}/smaps-${label}.json`, r.stdout)
  const s = hostState('h1'); n[label] = { server: [s.server, s.serverPid, s.serverMb], daemon: [s.daemon, s.daemonPid, s.daemonMb], cgMb: Math.round(v.cg['memory.current'] / 1048576), procs: v.procs.length, upS: Math.round(+hx('h1', `echo $(( $(cut -d. -f1 /proc/uptime) - $(cut -d' ' -f22 /proc/${s.serverPid}/stat) / 100 ))`, { ok: false }).trim()), cpuS: Math.round(+hx('h1', `echo $(( $(cut -d' ' -f14 /proc/${s.serverPid}/stat) + $(cut -d' ' -f15 /proc/${s.serverPid}/stat) ))`, { ok: false }).trim() / 100), env: v.procs.map((p) => [p.pid, p.ppid, p.exe.split('/').pop(), p.env]) }
}
const starts = {}
const cache = () => { const s = hostState('h1'); const r = { server: s.server, serverPid: s.serverPid }
  r.cache = hx('h1', 'cd ~/.orca-remote; for d in $(find . -maxdepth 3 -name ".orcad-compile-cache"); do echo "$d $(find $d -type f | wc -l) files $(du -sk $d | cut -f1) KB"; done', { ok: false }).trim()
  if (s.serverPid) { r.slot = hx('h1', `readlink /proc/${s.serverPid}/cwd; tr '\\0' ' ' < /proc/${s.serverPid}/cmdline | cut -c1-400`, { user: 'root', ok: false }).trim(); (starts[s.server] ??= new Set()).add(`${s.serverPid}@${hx('h1', `cut -d' ' -f22 /proc/${s.serverPid}/stat; cat /proc/sys/kernel/random/boot_id | cut -c1-4`, { user: 'root', ok: false }).trim()}`); r.startsSeen = Object.fromEntries(Object.entries(starts).map(([k, v]) => [k, v.size])) }
  return r }
await serveRelease(); hostUp('h1'); await until('ssh', () => sshWorks('h1'), 30000)
hx('h1', "sed -i '/ORCA_BROWSER/d' /etc/environment; rm -rf /usr/bin/chromium /usr/lib/chromium", { user: 'root' })
// A value the user set wins, so Orca then leaves its own memory setting (#85833) out.
if (process.env.MODE === 'node-plain') hx('h1', 'echo GLIBC_TUNABLES=glibc.malloc.perturb=0 >> /etc/environment', { user: 'root' })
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
const calm = async (n) => { for (let k = 0; ; k++) try { return await output() } catch (e) { if (k > 4) throw e; n.frozen = (n.frozen ?? 0) + 1; await ui.newTerminal(); await sleep(2000) } }
const med = (a) => [...a].sort((x, y) => x - y)[a.length >> 1]
await step('setup', async (n) => {
  await start(); await sleep(4000); await ui.clear(); await ui.addHost('h1'); n.connectMs = await ui.connect('h1')
  await ui.addProject('h1', '/home/tester/demo', 'git'); await ui.clear()
  if (bunMode) { await until('the Bun slot', () => / bun/.test(slots('h1')), 300000, 2000); await sleep(8000); await ui.disconnect('h1'); n.switchMs = await ui.connect('h1') }
  await sleep(3000)
  // Bun terminals start with the next daemon; the server keeps its first start.
  if (daemonMode) {
    if (process.arch === 'arm64') hx('h1', `printf '{"schemaVersion":1,"enabled":true}\\n' > ~/.orca-remote/orcad-bun-daemon.json`)
    await until('the daemon switch on the host', () => /true/.test(hx('h1', 'cat ~/.orca-remote/orcad-bun-daemon.json', { ok: false })), 60000, 1000); await sleep(2000)
    hx('h1', 'pkill -HUP -f "[s]hell-ready/bash/rcfile"', { ok: false }); await sleep(3000)
    const x = hostState('h1'); if (x.daemon !== 'none') { hx('h1', `kill ${x.daemonPid}`, { ok: false }); await sleep(2000) }
  }
  await ui.openWorkspace('main'); if (!(await ui.term().isVisible().catch(() => false))) await ui.newTerminal()
  while ((await ui.tabs().count()) < 3) await ui.newTerminal()
  await sleep(2000); n.shell = await ui.run('h1', 'true').catch(async () => { await ui.newTerminal(); return ui.run('h1', 'true') }); const s = right(); n.now = [s.server, s.daemon]; n.start = cache()
}, F)
const docker4g = () => spawnSync('docker', ['update', '--memory', '4g', '--memory-swap', '4g', 'h1'])
const phases = async (tag) => {
  await step(`${tag}: idle and work`, async (n) => {
    await quiet(30000); read(`${tag}-idle30`, n); await quiet(90000); read(`${tag}-idle120`, n); await quiet(270000); read(`${tag}-idle390`, n)
    n.outputMs = []; for (let i = 0; i < 3; i++) n.outputMs.push(await calm(n))
    await ui.run('h1', 'cd ~/demo; for i in $(seq 40); do echo $i >> rows.txt; git status -s; done; git diff | head -50'); await calls()
    await quiet(10000); read(`${tag}-work10`, n); await quiet(110000); read(`${tag}-work120`, n); await quiet(270000); read(`${tag}-work390`, n)
    // The server looks again only after 2, 4, 8 or 15 minutes of rest, so one much later reading.
    if (tag === 'later') { await quiet(780000); read(`${tag}-work1170`, n) }
    right(); n.start = cache()
  }, F)
  if (process.env.SHORT) return
  await limits(`${tag}: limits`)
  docker4g()
}
const limits = (name) => step(name, async (n) => {
  docker4g(); await ui.type('true'); const s = right(); const round = async (out) => ({ out: await out(), call: await calls() })
  const three = async (out = output) => { const r = []; for (let i = 0; i < 3; i++) r.push(await round(out)); return { out: med(r.map((x) => x.out)), call: med(r.map((x) => x.call)) } }
  n.free = await three(() => calm(n)); n.limits = []
  const ev = () => ({ oom: +/oom_kill (\d+)/.exec(hx('h1', 'cat /sys/fs/cgroup/memory.events', { user: 'root' }))?.[1], refault: +/workingset_refault_file (\d+)/.exec(hx('h1', 'cat /sys/fs/cgroup/memory.stat', { user: 'root' }))?.[1] })
  const L = [640, 576, 512, 448, 416, 384, 352, 320, 288, 256, 240, 224, 208, 192, 176, 160, 144, 128, 112, 96]
  for (let i = 0; i < L.length; i++) { const mb = L[i], a0 = ev()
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
    if (/timed out/.test(r.bad ?? '')) {
      const b = ev(); r.oom = b.oom - a0.oom; r.refaultMb = Math.round((b.refault - a0.refault) / 256); r.seqBlocked = hx('h1', 'pgrep -x seq | wc -l', { ok: false }).trim(); const y = hostState('h1'); r.samePids = y.serverPid === s.serverPid && y.daemonPid === s.daemonPid
      // Without memory pressure this is the frozen flood (lab/stall), not a lack of memory: noted, a new terminal, and the same limit once more.
      if (r.oom === 0 && r.refaultMb < 100 && r.samePids && (n.frozeN ?? 0) < 6) { n.froze = { ...r }; n.frozeN = (n.frozeN ?? 0) + 1; n.limits.pop(); await ui.newTerminal(); await sleep(2000); i--; continue }
    }
    if (r.bad) break
  }
  n.needMb = n.limits.filter((r) => !r.bad).at(-1)?.mb ?? null
})

await phases('first')
if (process.env.SHORT) { await quit().catch(() => {}); fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ mode: process.env.MODE, results })); spawnSync('docker', ['rm', '-f', 'h1']); process.exit(results.every((r) => r.ok) ? 0 : 1) }
await step('restart of the host', async (n) => {
  // The limits killed the server on purpose; past the app's 10 minutes it starts one again.
  await sleep(610000)
  spawnSync('docker', ['stop', '-t', '5', 'h1']); spawnSync('bash', ['-c', 'sync; echo 3 | sudo tee /proc/sys/vm/drop_caches']); spawnSync('docker', ['start', 'h1']); await until('ssh', () => sshWorks('h1'), 60000); execFileSync('docker', ['cp', '../mem/smaps.py', 'h1:/tmp/smaps.py'])
  // v1.4.324 stays stopped after three kills, and says to disconnect and connect again.
  await answers().catch(async () => { n.reconnected = true; await ui.clear().catch(() => {}); await ui.disconnect('h1').catch((e) => { n.disconnect = String(e.message).slice(0, 160) }); await ui.connect('h1'); await answers() }); await ui.openWorkspace('main'); if (!(await ui.term().isVisible().catch(() => false))) await ui.newTerminal()
  while ((await ui.tabs().count()) < 3) await ui.newTerminal()
  await sleep(2000); n.shell = await ui.run('h1', 'true').catch(async () => { await ui.newTerminal(); return ui.run('h1', 'true') }); const s = right(); n.now = [s.server, s.daemon]; n.start = cache()
}, F)
await phases('later')
spawnSync('docker', ['update', '--memory', '4g', '--memory-swap', '4g', 'h1'])
await quit().catch(() => {}); fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ mode: process.env.MODE, results })); spawnSync('docker', ['rm', '-f', 'h1']); process.exit(results.every((r) => r.ok) ? 0 : 1)
