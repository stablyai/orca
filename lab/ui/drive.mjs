import fs from 'node:fs'
import { MODE, bunMode, daemonMode, OUT, HOME, UD, VERSION, log, step, start, quit, app, api, rpc, until, must, sleep, hx, hostUp, sshWorks, drop, hostState, slots, policy, downloads, serveRelease, sudo, shot, results } from './lib.mjs'
import * as ui from './ui.mjs'
import { spawnSync } from 'node:child_process'
const ON = { killSwitch: false, rolloutPercent: 0 }
const policies = { ...(bunMode ? { 'linux-server': ON } : {}), ...(daemonMode ? { 'linux-server-daemon': ON } : {}) }
const want = bunMode ? 'bun' : 'node', wantDaemon = daemonMode ? 'bun' : 'node'
const p = () => app.page
const brief = (s) => ({ server: s.server, serverMb: s.serverMb, daemon: s.daemon, daemonMb: s.daemonMb })
const release = await serveRelease()
hostUp('h1'); hostUp('h2'); await until('ssh', () => sshWorks('h1') && sshWorks('h2'), 30000)
policy(policies)
fs.writeFileSync(`${UD}/orca-data.json`, JSON.stringify({
  settings: { uiLanguage: 'en', defaultTuiAgent: 'blank', terminalGpuAcceleration: 'off', sidebarSectionsIntro: 'dismissed', nativeChatProviders: { claude: true }, telemetry: { optedIn: false, installId: '00000000-0000-4000-8000-000000000000', existedBeforeTelemetryRelease: false } },
  onboarding: { flowVersion: 4, closedAt: 1, outcome: 'completed', lastCompletedStep: 5 },
  ui: { contextualToursAutoEligible: false, contextualToursSeenIds: ['workspace-board', 'browser', 'browser-extensions', 'tasks', 'automations', 'workspace-creation'], browserImportHintHidden: true, worktreeCardsIntroNoticeSeen: true }, repos: [] }))

let shell1, keepFile
await step('app starts', async (n) => { await start(); await sleep(4000); n.version = await api('window.api.updater?.getVersion?.() ?? null').catch(() => null); n.errors = await p().getByText(/something went wrong/i).count(); must(n.errors === 0, 'error page') }, { fatal: true })
await step('settings: opt in to Bun with the real switch', async (n) => {
  await ui.openSettings(/Experimental/); const sw = p().getByRole('switch', { name: 'Toggle Bun AOT runtime' }); await sw.scrollIntoViewIfNeeded(); n.before = await sw.getAttribute('aria-checked'); await sw.click()
  await until('saved', async () => (await api('window.api.settings.get()')).experimentalBunAotRuntime === true); n.status = await api('window.api.app.bunAotRuntime.getStatus()'); await ui.clear()
  await quit(); await start(); await sleep(3000); must((await api('window.api.settings.get()')).experimentalBunAotRuntime === true, 'lost after restart')
}, { fatal: true })
await step('add the SSH host', async () => { await ui.addHost('h1') }, { fatal: true })
await step('first connect installs the Node server', async (n) => { n.connectMs = await ui.connect('h1'); const s = hostState('h1'); Object.assign(n, brief(s)); must(s.server === 'node', `server is ${s.server}`); must(ui.id('h1'), 'no environment') }, { fatal: true })
await step('open the git project', async () => { await ui.addProject('h1', '/home/tester/demo', 'git'); await ui.row('demo').waitFor().catch(() => {}); await ui.clear(); log(await ui.rows().allInnerTexts()) }, { fatal: true })
await step('open the plain folder', async () => { await ui.addProject('h1', '/home/tester/plain', 'folder'); await ui.clear(); log(await ui.rows().allInnerTexts()) })
export { ui }
if (process.env.STOP_AFTER_SETUP) process.exit(0)
