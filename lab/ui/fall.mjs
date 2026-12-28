/* oxlint-disable eslint/curly, eslint/no-unused-vars, eslint/max-lines -- throwaway lab script, never merged */
/* lab/rel325/RULE.md, parts C to G: CASE crash | hang | damaged | wrong | distro */
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { OUT, UD, VERSION, log, step, start, quit, app, api, rpc, until, must, sleep, hx, hostUp, sshWorks, hostState, slots, policy, serveRelease, downloads, results } from './lib.mjs'
import * as ui from './ui.mjs'
const CASE = process.env.CASE, ARM = process.arch === 'arm64', REFUSED = CASE === 'distro' && ARM && process.env.HOST_IMAGE === 'host-ubuntu18', F = { fatal: true }
const release = await serveRelease(); hostUp('h1'); await until('ssh', () => sshWorks('h1'), 60000)
policy({ [ARM ? 'linux-server-arm64' : 'linux-server']: { killSwitch: false, rolloutPercent: 0 } })
fs.writeFileSync(`${UD}/orca-data.json`, JSON.stringify({ settings: { uiLanguage: 'en', defaultTuiAgent: 'blank', terminalGpuAcceleration: 'off', sidebarSectionsIntro: 'dismissed', experimentalBunAotRuntime: true, telemetry: { optedIn: false, installId: '00000000-0000-4000-8000-000000000000', existedBeforeTelemetryRelease: false } }, onboarding: { flowVersion: 4, closedAt: 1, outcome: 'completed', lastCompletedStep: 5 }, ui: { contextualToursAutoEligible: false, contextualToursSeenIds: ['workspace-board', 'browser', 'browser-extensions', 'tasks', 'automations', 'workspace-creation'], browserImportHintHidden: true, worktreeCardsIntroNoticeSeen: true }, repos: [] }))
const state = () => { const s = hostState('h1'); return { server: s.server, pid: s.serverPid, daemon: s.daemon, daemonPid: s.daemonPid } }
const alive = (list) => list.filter((x) => hx('h1', `readlink /proc/${x.pid}/exe; cut -d' ' -f22 /proc/${x.pid}/stat`, { ok: false, user: 'root' }) === x.id)
const answers = (ms) => until('the host answers the app', () => rpc(ui.id('h1'), 'status.get', {}, 5000), ms, 1000)
const record = () => hx('h1', 'cat ~/.orca-remote/orcad-runtime-fallback.json', { ok: false })
let shells = []
const kept = (n) => { n.shells = `${alive(shells).length} of ${shells.length}`; must(alive(shells).length === shells.length, 'a shell was lost') }
const command = async (n) => { await ui.openWorkspace('main'); await ui.tabs().first().click(); await sleep(1500); n.shell = await ui.run('h1', 'true', 60000); must(+n.shell.split(':')[0] === shells[0].pid, 'another shell') }
await step('app starts', async (n) => { await start(); await sleep(4000); await ui.clear(); n.version = await api('window.api.updater?.getVersion?.() ?? null').catch(() => null); must(n.version === VERSION, `the app is ${n.version}`); await ui.addHost('h1') }, F)
if (REFUSED) {
  await step('the host is refused, as without the switch', async (n) => {
    await ui.connect('h1', 90000).then(() => { n.connected = true }, (e) => { n.error = String(e.message).slice(0, 200) })
    n.says = (await app.page.locator('body').innerText()).match(/[^\n]*No Orca runtime supports[^\n]*/)?.[0]; n.slots = slots('h1'); must(!n.connected && n.says && !/ bun/.test(n.slots), 'not the designed refusal')
  })
  await quit().catch(() => {}); process.exit(results.every((r) => r.ok) ? 0 : 1)
}
await step('first connect on Node, 4 terminals', async (n) => {
  n.libc = hx('h1', '(ldd --version 2>&1 || true) | head -1'); n.connectMs = await ui.connect('h1'); Object.assign(n, state()); must(n.server === 'node', n.server)
  await ui.addProject('h1', '/home/tester/demo', 'git'); await ui.clear(); await ui.openWorkspace('main'); if (!(await ui.term().isVisible().catch(() => false))) await ui.newTerminal()
  while ((await ui.tabs().count()) < 4) await ui.newTerminal()
  for (let i = 0; i < 4; i++) { await ui.tabs().nth(i).click(); await sleep(1200); const pid = +(await ui.run('h1', 'true', 60000)).split(':')[0]; shells.push({ pid, id: hx('h1', `readlink /proc/${pid}/exe; cut -d' ' -f22 /proc/${pid}/stat`, { user: 'root' }) }) }
  must(new Set(shells.map((x) => x.pid)).size === 4, 'not 4 shells'); kept(n)
}, F)
if (['damaged', 'wrong', 'distro'].includes(CASE)) {
  await step('no Bun server reaches the host', async (n) => {
    if (CASE !== 'distro') await until('the app fetched the file', () => downloads.some((u) => /tar\.zst$/.test(u)), 120000, 1000)
    await sleep(CASE === 'distro' ? 180000 : 120000); n.downloads = [...downloads]; n.slots = slots('h1'); must(!/ bun/.test(n.slots), 'a Bun server on the host')
    n.desktop = ['bun-linux-server', 'bun-linux-server-arm64'].flatMap((d) => { try { return fs.readdirSync(`${UD}/${d}`).map((x) => `${d}/${x}`) } catch { return [] } })
    if (CASE !== 'distro') must(!n.desktop.some((x) => x.endsWith(`/${VERSION}`)), 'the desktop kept a bad file')
    n.log = fs.readFileSync(`${OUT}/app-1.log`, 'utf8').split('\n').filter((l) => /Bun server|keeps its Node server/.test(l)).slice(-4)
  })
  await step('after a reconnect still on Node, terminals live, heavy output', async (n) => {
    await ui.disconnect('h1'); n.connectMs = await ui.connect('h1'); await sleep(8000); Object.assign(n, state()); must(n.server === 'node', n.server); must(!/ bun/.test(slots('h1')), 'a Bun server on the host'); kept(n); await command(n); await ui.run('h1', 'seq 1 200000', 60000)
  })
} else {
  await step('the Bun server is installed beside and the next connect uses it', async (n) => {
    await until('the Bun slot', () => / bun/.test(slots('h1')), 420000, 2000); await sleep(10000); n.slots = slots('h1'); if (process.env.SERVER_SHA) { n.sha = hx('h1', 'sha256sum ~/.orca-remote/orcad-*/orcad'); must(n.sha.includes(process.env.SERVER_SHA), 'not the published program') }
    await ui.disconnect('h1'); n.connectMs = await ui.connect('h1'); await sleep(4000); Object.assign(n, state()); must(n.server === 'bun', n.server); kept(n); await command(n)
  }, F)
  if (CASE === 'crash') {
    await step('first crash: Bun again, by itself', async (n) => {
      const a = state(); hx('h1', `kill -SEGV ${a.pid}`); const t = Date.now(); await until('another server', () => { const s = state(); return s.server !== 'none' && s.pid !== a.pid }, 240000, 500); n.backMs = Date.now() - t
      await answers(240000); await sleep(5000); Object.assign(n, state()); n.record = record(); must(n.server === 'bun', n.server); must(n.daemonPid === a.daemonPid, 'another terminal service'); kept(n)
    }, F)
    await step('second crash: Node, by itself', async (n) => {
      const a = state(); hx('h1', `kill -SEGV ${a.pid}`); const t = Date.now(); await until('the Node server', () => state().server === 'node', 300000, 500); n.backMs = Date.now() - t
      await answers(240000); await sleep(5000); Object.assign(n, state()); n.record = record(); must(n.server === 'node', n.server); must(n.daemonPid === a.daemonPid, 'another terminal service'); must(JSON.parse(n.record).failed, 'no failure in the record'); kept(n); await command(n)
    }, F)
  } else {
    await step('frozen server: Node, without a click', async (n) => {
      await sleep(200000); const a = state(); must(a.server === 'bun', a.server)
      hx('h1', `mkdir -p /sys/fs/cgroup/frz && echo ${a.pid} > /sys/fs/cgroup/frz/cgroup.procs && echo 1 > /sys/fs/cgroup/frz/cgroup.freeze`, { user: 'root' }); await sleep(1000)
      n.state = hx('h1', `cut -d' ' -f3 /proc/${a.pid}/stat`, { user: 'root' }); must(!/[TtZX]/.test(n.state), `state ${n.state}`)
      const t = Date.now(); await until('the Node server', () => state().server === 'node', 720000, 1000); n.backMs = Date.now() - t; await answers(120000); await sleep(5000)
      Object.assign(n, state()); n.record = record(); must(n.daemonPid === a.daemonPid, 'another terminal service'); must(JSON.parse(n.record).failed, 'no failure in the record'); kept(n); await command(n)
    }, F)
  }
  await step('app restart and new connect: still Node', async (n) => {
    await quit(); await start(); await sleep(5000); await answers(180000); await sleep(90000); await ui.disconnect('h1'); await ui.connect('h1'); await sleep(8000); Object.assign(n, state()); must(n.server === 'node', n.server); kept(n); await command(n)
  })
}
fs.writeFileSync(`${OUT}/host.txt`, `${record()}\n${slots('h1')}`)
await quit().catch(() => {}); release.close(); process.exit(results.every((r) => r.ok) ? 0 : 1)
