/* oxlint-disable eslint/curly, no-await-in-loop -- throwaway lab driver, never merged */
// A second desktop with a profile of its own on the same host; says once a second whether its server answers.
import fs from 'node:fs'
import { OUT, UD, app, policy, quit, rpc, sleep, start } from './lib.mjs'
import * as ui from './ui.mjs'
policy({})
fs.writeFileSync(
  `${UD}/orca-data.json`,
  JSON.stringify({
    settings: {
      uiLanguage: 'en',
      defaultTuiAgent: 'blank',
      terminalGpuAcceleration: 'off',
      sidebarSectionsIntro: 'dismissed',
      nativeChatProviders: { claude: true },
      telemetry: {
        optedIn: false,
        installId: '00000000-0000-4000-8000-000000000000',
        existedBeforeTelemetryRelease: false
      }
    },
    onboarding: { flowVersion: 4, closedAt: 1, outcome: 'completed', lastCompletedStep: 5 },
    ui: {
      contextualToursAutoEligible: false,
      contextualToursSeenIds: [
        'workspace-board',
        'browser',
        'browser-extensions',
        'tasks',
        'automations',
        'workspace-creation'
      ],
      featureTipsSeenIds: ['bots-teammate', 'agent-session-search', 'orca-cli', 'cmd-j-palette', 'voice-dictation'],
      browserImportHintHidden: true,
      worktreeCardsIntroNoticeSeen: true
    },
    repos: []
  })
)

await start()
await sleep(4000)
await ui.cards()
await ui.addHost('h1')
await ui.connect('h1')
const installs = () => fs.readFileSync(`${OUT}/app-${app.launches}.log`, 'utf8').split('installing them again').length - 1
while (!fs.existsSync(`${OUT}/stop`)) {
  const answers = await rpc(ui.id('h1'), 'status.get', {}, 3000).then(() => true, () => false)
  fs.appendFileSync(`${OUT}/said.jsonl`, `${JSON.stringify({ at: Date.now(), answers, installs: installs() })}\n`)
  await sleep(1000)
}
await app.page.screenshot({ path: `${OUT}/end.png`, timeout: 8000 }).catch(() => {})
await quit()
process.exit(0)
