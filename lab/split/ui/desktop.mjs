/* oxlint-disable eslint/curly -- throwaway lab driver, never merged */
// LAB ONLY. PLAN=session: a normal hour of a real desktop on an SSH host. PLAN=install: how long installing on a host takes.
// PLAN=memory: the session's first part, the server's memory by type at each stage, and a forced hand-back at STOP. See ../MEMORY.md
import fs from 'node:fs'
import {
  OUT,
  UD,
  start,
  quit,
  app,
  until,
  must,
  sleep,
  hx,
  hostUp,
  sshWorks,
  hostState,
  slots,
  log,
  rpc,
  policy,
  bunMode,
  serveRelease,
  step
} from './lib.mjs'
import * as ui from './ui.mjs'
import * as mem from './mem.mjs'
const p = () => app.page
const REST = +(process.env.REST ?? 300000)
await serveRelease()
hostUp('h1')
await until('ssh', () => sshWorks('h1'), 30000)
const MEMORY = process.env.PLAN === 'memory'
if (MEMORY) mem.setup()
if (process.env.RECORD) hx('h1', 'mkdir -m 777 /tmp/orca-mem', { user: 'root' })
const bunOn = { killSwitch: false, rolloutPercent: 0 }
policy(bunMode ? { 'linux-server': bunOn, 'linux-server-v2': bunOn } : {})
fs.writeFileSync(
  `${UD}/orca-data.json`,
  JSON.stringify({
    settings: {
      uiLanguage: 'en',
      defaultTuiAgent: 'blank',
      terminalGpuAcceleration: 'off',
      sidebarSectionsIntro: 'dismissed',
      nativeChatProviders: { claude: true },
      ...(bunMode ? { experimentalBunAotRuntime: true } : {}),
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
      browserImportHintHidden: true,
      worktreeCardsIntroNoticeSeen: true
    },
    repos: []
  })
)
let told = 0
/** The server's private memory, and what it loaded since the last look (the build with readable names logs that). */
const look = (n) => {
  const s = hostState('h1')
  n.server = s.server
  n.pid = s.serverPid
  const mb = (pid) =>
    Math.round(
      hx('h1', `awk '/^Private_Dirty/{s+=$2} END{print s}' /proc/${pid}/smaps_rollup`, {
        user: 'root'
      }) / 102.4
    ) / 10
  n.serverMb = mb(s.serverPid)
  n.daemonMb = s.daemonPid ? mb(s.daemonPid) : null
  const late = hx('h1', "grep -rahs '^\\[late\\]' ~/.orca-remote --include='*.log'", { ok: false })
    .split('\n')
    .filter(Boolean)
  n.lateFiles = late.slice(told).filter((l) => l.includes(' FILE '))
  n.lateNames = late.slice(told).filter((l) => !l.includes(' FILE ')).length
  told = late.length
  fs.writeFileSync(`${OUT}/late.txt`, late.join('\n'))
}
const looked = (name, f, o) =>
  step(
    name,
    async (n) => {
      await f(n)
      look(n)
      if (MEMORY) await mem.stage(name, n)
    },
    o
  )
const fatal = { fatal: true }
/** The card says Connected before the server answers, so wait for an answer from a server that runs now. */
const connect = async (n) => {
  const t = Date.now()
  await ui.connect('h1')
  n.cardMs = Date.now() - t
  await until('an answer', () => rpc(ui.id('h1'), 'settings.get', {}, 5000), 120000, 50)
  n.answerMs = Date.now() - t
  must(hostState('h1').serverPid, 'no server runs')
}
await step('app starts', () => start().then(() => sleep(4000)), fatal)
await step('turn on Chat UI from its card', async () => {
  const b = p().getByRole('button', { name: 'Use Chat UI' })
  await b.waitFor({ timeout: 8000 })
  await b.click()
  await b.waitFor({ state: 'hidden' })
})
// Newer builds greet with cards that cover the page whenever they come up.
if (process.env.RECORD)
  for (const [card, button] of [
    ['Start anywhere, follow in Threads', 'Not now'],
    ['Get the latest models sooner', 'Got it']
  ]) {
    const at = p().getByRole('complementary', { name: card })
    await p().addLocatorHandler(at, () => at.getByRole('button', { name: button }).last().click())
  }
await step('add the SSH host', () => ui.addHost('h1'), fatal)
await looked(
  'first connect installs the server',
  async (n) => {
    await connect(n)
    must(ui.id('h1'), 'no environment')
  },
  fatal
)
if (process.env.PLAN === 'install') {
  for (const i of [1, 2, 3, 4]) {
    await looked(`install again on a clean host ${i}`, async (n) => {
      await ui.disconnect('h1')
      hx(
        'h1',
        'pkill -9 -u tester -f orca; sleep 1; rm -rf ~/.orca-remote ~/.orca ~/.config/orca',
        {
          user: 'tester',
          ok: false
        }
      )
      hx('h1', 'rm -rf /home/tester/.orca-remote; pgrep -u tester -fa orca-remote || true', {
        user: 'root'
      })
      await connect(n)
    })
    await looked(`connect again to the running server ${i}`, async (n) => {
      await ui.disconnect('h1')
      await connect(n)
    })
    await looked(`start the installed server ${i}`, async (n) => {
      await ui.disconnect('h1')
      await sleep(3000)
      const { serverPid } = hostState('h1')
      hx(
        'h1',
        `kill -TERM ${serverPid}; while kill -0 ${serverPid} 2>/dev/null; do sleep 0.2; done`
      )
      await connect(n)
    })
  }
  await quit()
  process.exit(process.exitCode ?? 0)
}
// The first install is always the Node server; the Bun one is put beside it and starts at the next connect.
if (MEMORY && bunMode)
  await looked(
    'switch to the Bun server',
    async () => {
      await until('the Bun server beside it', () => / bun/.test(slots('h1')), 300000, 2000)
      await sleep(8000)
      await ui.disconnect('h1')
      await connect({})
      const { server } = hostState('h1')
      must(server === 'bun', `the server runs on ${server}`)
    },
    fatal
  )
if (MEMORY) mem.watch(hostState('h1').serverPid)
const row = (name) => ui.openWorkspace(name)
await looked('connected, nothing open, 60 s', () => sleep(60000))
await looked(
  'open the git project',
  async () => {
    await ui.addProject('h1', '/home/tester/demo', 'git')
    await ui.clear()
  },
  fatal
)
await looked('first terminal', async () => {
  await row('main')
  await ui.term().waitFor({ timeout: 30000 })
  await sleep(3000)
  await ui.run('h1', 'uname -s')
})
await looked('three more terminals', async () => {
  for (let i = 0; i < 3; i++) {
    await ui.newTerminal()
    await ui.run('h1', 'seq 1 2000')
  }
})
await looked('four terminals, 60 s', () => sleep(60000))
const chat = () => p().locator('[data-native-chat-root="true"]:visible').first()
await looked('chat: first answer', async () => {
  await p()
    .getByRole('button', { name: 'New tab', exact: true })
    .locator('visible=true')
    .first()
    .click()
  await p()
    .getByRole('menuitem', { name: /^Claude(?:\s|$)/i })
    .first()
    .click()
  await chat().waitFor({ timeout: 60000 })
  await chat().locator('[data-native-chat-prompt-editor="true"]').first().click()
  await p().keyboard.type('hello there')
  await chat().getByRole('button', { name: 'Send', exact: true }).click()
  await chat().getByText('Stub reply.').first().waitFor({ timeout: 60000 })
})
await looked('four terminals and a chat, quiet minutes', () => sleep(REST))
await looked('new workspace on a git worktree', async () => {
  await ui.newWorkspace('demo', 'feature-one', 'Create worktree')
  await sleep(3000)
})
await looked('search in files', async () => {
  await row('main')
  await p().keyboard.press('Control+Shift+F')
  const i = p().locator('[data-file-search-input="true"]:visible')
  await i.fill('needle_')
  await i.press('Control+Enter')
  await p().locator('[data-combined-search-results]').getByText('values.py').first().waitFor()
})
await looked('source control: diff of a change', async () => {
  hx('h1', "sed -i 's/Hello/Hey/' ~/demo/src/greet.js")
  await p().keyboard.press('Control+Shift+G')
  await p()
    .locator(
      '[data-testid="source-control-entry"][data-source-control-path="src/greet.js"]:visible'
    )
    .first()
    .click()
  await p().locator('.monaco-diff-editor:visible').first().waitFor()
})
await looked('settings: every page, 2 s each', async (n) => {
  await ui.openSettings()
  const pages = p().locator('[data-settings-sidebar] button:visible')
  n.pages = await pages.count()
  for (let i = 0; i < n.pages; i++) {
    await pages
      .nth(i)
      .click({ timeout: 2000 })
      .catch(() => {})
    if (!(await p().locator('[data-settings-sidebar]').isVisible())) await ui.openSettings()
    await sleep(2000)
  }
  await ui.clear()
})
await looked('quiet minutes after work', () => sleep(REST))
await looked('close the app, 60 s', async () => {
  await quit()
  await sleep(60000)
})
log('done')
process.exit(process.exitCode ?? 0)
