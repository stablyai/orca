/* oxlint-disable eslint/curly -- throwaway lab script, never merged */
/* the older app on its own profile; takes one JSON command a line, answers with @@{...} */
import fs from 'node:fs'
import readline from 'node:readline'
import { OUT, UD, start, quit, api, rpc, shot, sleep, policy, SWITCH } from './lib.mjs'
import * as ui from './ui.mjs'
const BUN = process.env.OTHER_BUN === '1'
policy(BUN ? { [SWITCH]: { killSwitch: false, rolloutPercent: 0 } } : {})
fs.writeFileSync(`${UD}/orca-data.json`, JSON.stringify({ settings: { uiLanguage: 'en', defaultTuiAgent: 'blank', terminalGpuAcceleration: 'off', sidebarSectionsIntro: 'dismissed', experimentalBunAotRuntime: BUN, telemetry: { optedIn: false, installId: '00000000-0000-4000-8000-000000000001', existedBeforeTelemetryRelease: false } }, onboarding: { flowVersion: 4, closedAt: 1, outcome: 'completed', lastCompletedStep: 5 }, ui: { contextualToursAutoEligible: false, contextualToursSeenIds: ['workspace-board', 'browser', 'browser-extensions', 'tasks', 'automations', 'workspace-creation'], browserImportHintHidden: true, worktreeCardsIntroNoticeSeen: true }, repos: [] }))
const card = async () => { await ui.hostsPage(); const t = (await ui.card('h1').innerText()).replace(/\s+/g, ' ').slice(0, 300); await ui.clear(); return t }
const cmds = {
  async start() { await start(); await sleep(4000); await ui.clear(); return api('window.api.updater?.getVersion?.() ?? null') },
  async add() { await ui.addHost('h1') },
  async project() { await ui.addProject('h1', '/home/tester/demo', 'git') },
  connect: (ms) => ui.connect('h1', ms),
  disconnect: () => ui.disconnect('h1'),
  async answers() { const all = await ui.envs(); return rpc((all.find((e) => JSON.stringify(e).includes('h1')) ?? all.at(-1)).id, 'status.get', {}, 8000).then(() => true, (e) => String(e.message).slice(0, 160)) },
  attempt: () => ui.attempt('h1'), leave: () => ui.leave('h1'),
  card, shot: (n) => shot(n), quit: () => quit()
}
let line = Promise.resolve()
readline.createInterface({ input: process.stdin }).on('line', (l) => { line = line.then(async () => { const { id, cmd, arg } = JSON.parse(l); let r; try { r = { id, value: (await cmds[cmd](arg)) ?? null } } catch (e) { r = { id, error: String(e.message).slice(0, 400) }; await shot(`other-${id}-${cmd}-error`).catch(() => {}) } console.log(`@@${JSON.stringify(r)}`); if (cmd === 'quit' && arg === 'last') process.exit(0) }) })
fs.writeFileSync(`${OUT}/up`, '')
