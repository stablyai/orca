/* oxlint-disable eslint/curly -- throwaway lab driver, never merged */
// LAB ONLY. One of K real desktops on one SSH host for an hour; lab/growth/RULE.md. ACT=quiet|chat|steady|many|bursts CLIENT=1..K
import fs from 'node:fs'
import {
  UD,
  start,
  quit,
  app,
  until,
  sleep,
  hx,
  hostUp,
  sshWorks,
  hostState,
  log,
  rpc,
  policy,
  step
} from './lib.mjs'
import * as ui from './ui.mjs'
const { ACT, SHARED } = process.env,
  CLIENT = +process.env.CLIENT,
  first = CLIENT === 1,
  MIN = +(process.env.MINUTE ?? 60000),
  fatal = { fatal: true },
  p = () => app.page,
  between = (a, b) => a + Math.random() * (b - a),
  mark = (name) => `${SHARED}/${name}`
if (first) {
  hostUp('h1')
  await until('ssh', () => sshWorks('h1'), 30000)
  hx('h1', 'mkdir -m 777 /tmp/orca-mem', { user: 'root' })
} else await until('the first desktop', () => fs.existsSync(mark('server')), 600000, 500)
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
      browserImportHintHidden: true,
      worktreeCardsIntroNoticeSeen: true
    },
    repos: []
  })
)
await step('app starts', () => start().then(() => sleep(4000)), fatal)
await step('turn on Chat UI from its card', async () => {
  const b = p().getByRole('button', { name: 'Use Chat UI' })
  await b.waitFor({ timeout: 8000 })
  await b.click()
  await b.waitFor({ state: 'hidden' })
})
for (const [card, button] of [
  ['Start anywhere, follow in Threads', 'Not now'],
  ['Get the latest models sooner', 'Got it']
]) {
  const at = p().getByRole('complementary', { name: card })
  await p().addLocatorHandler(at, () => at.getByRole('button', { name: button }).last().click())
}
// Five apps that start together are slow enough for a menu to close under the click.
await step(
  'add the SSH host',
  async () => {
    for (let tries = 1; ; tries++) {
      try {
        return await ui.addHost('h1')
      } catch (e) {
        if (tries === 3) throw e
        await ui.clear()
      }
    }
  },
  fatal
)
await step(
  'connect',
  async () => {
    await ui.connect('h1')
    await until('an answer', () => rpc(ui.id('h1'), 'settings.get', {}, 5000), 120000, 50)
  },
  fatal
)
// The session's clock starts with the server.
if (first) fs.writeFileSync(mark('server'), String(Date.now()))
const T0 = +fs.readFileSync(mark('server'), 'utf8'),
  at = (minute) => sleep(Math.max(0, T0 + minute * MIN - Date.now()))
await step(
  'open the project',
  async () => {
    if (first) {
      await ui.addProject('h1', '/home/tester/demo', 'git')
      fs.writeFileSync(mark('project'), '')
    }
    await until('the project', () => fs.existsSync(mark('project')), 300000, 500)
    await ui.clear()
    await ui.row('main').waitFor({ timeout: 60000 })
    await ui.openWorkspace('main')
    if (!first) await sleep(between(2000, 6000))
    await ui.newTerminal()
    await ui.run('h1', 'uname -s')
  },
  fatal
)
/** Scripted keys with uneven gaps; not how a person types. */
const keys = async (n) => {
  for (let i = 0; i < n; i++) {
    await p().keyboard.press(String.fromCharCode(97 + Math.floor(Math.random() * 26)))
    await sleep(between(80, 250))
  }
}
const line = async () => {
  await ui.type('# ', false)
  await keys(60)
  await p().keyboard.press('Enter')
}
const chat = () => p().locator('[data-native-chat-root="true"]:visible').first()
const say = async (text) => {
  await chat().locator('[data-native-chat-prompt-editor="true"]').first().click()
  await p().keyboard.type(text, { delay: 90 })
  await chat().getByRole('button', { name: 'Send', exact: true }).click()
}
const openChat = async () => {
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
  await say('hello there')
  await chat().getByText('Stub reply.').first().waitFor({ timeout: 60000 })
}
const places = Array.from({ length: 8 }, (_, i) => `place-${i}`)
const ordinary = {
  begin: async () => {
    await line()
    await ui.run('h1', 'seq 1 2000')
    await openChat()
  },
  more: async () => {
    await say('and again')
    await sleep(8000)
  }
}
const busy = async () => {
  for (let i = 0; i < 6; i++) {
    await say('long-reply please')
    await sleep(between(15000, 25000))
  }
}
const ACTS = {
  quiet: ordinary,
  chat: {
    begin: async () => {
      await ordinary.begin()
      await busy()
    },
    more: busy
  },
  steady: ordinary,
  many: {
    begin: async () => {
      for (const name of places) {
        await ui.newWorkspace('demo', name, 'Create worktree')
        await sleep(3000)
      }
    },
    more: async () => {
      for (const name of places) {
        await ui.openWorkspace(name)
        await sleep(5000)
      }
    }
  }
}
if (ACT === 'bursts') {
  await step('typing bursts for the whole hour', async () => {
    await ui.type('cat > /dev/null')
    while (Date.now() < T0 + 60 * MIN) {
      await keys(Math.round(between(5, 20)))
      await sleep(between(30000, 60000))
    }
  })
} else {
  if (ACT === 'steady' && first)
    await step('a log that never stops', async () => {
      await ui.newTerminal()
      await ui.type(
        'while :; do seq -f "build step %g finished without a warning" 1 20; sleep 0.2; done'
      )
      await ui.newTerminal()
    })
  await at(4 + (CLIENT - 1) * 0.7)
  await step('first work', ACTS[ACT].begin)
  await at(24 + (CLIENT - 1) * 0.7)
  await step('second work', ACTS[ACT].more)
  await step('quiet until the hour is over', () => at(60))
}
await step('the server is the one that started', () => {
  const { serverPid, server } = hostState('h1')
  log('server', server, serverPid)
  if (server !== 'node') throw new Error(`server ${server}`)
})
fs.writeFileSync(mark(`done-${CLIENT}`), '')
if (first)
  await until(
    'the others',
    () =>
      fs.readdirSync(SHARED).filter((f) => f.startsWith('done-')).length === +process.env.CLIENTS ||
      Date.now() > T0 + 66 * MIN,
    600000,
    1000
  )
await quit()
log('done')
process.exit(process.exitCode ?? 0)
