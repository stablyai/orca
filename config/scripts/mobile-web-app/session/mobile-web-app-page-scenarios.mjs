import { once } from 'node:events'

const ARTIFACT_URL = 'https://share.onorca.dev/a/launch-dashboard'

function withArtifacts(host) {
  const results = {
    'artifacts.mobileAvailability': () => true,
    'artifacts.mobileList': () => ({
      status: 'ok',
      value: {
        artifacts: [
          {
            shareUrl: ARTIFACT_URL,
            artifact: {
              slug: 'launch-dashboard',
              title: 'Launch dashboard',
              sourceContentType: 'text/html',
              updatedAt: new Date().toISOString(),
              expiresAt: new Date(Date.now() + 86_400_000).toISOString()
            }
          }
        ]
      }
    })
  }
  return {
    ...host,
    handleRequest(frame, send, socket, options) {
      const result = results[frame.method]
      if (!result) {
        return host.handleRequest(frame, send, socket, options)
      }
      return send({
        id: frame.id,
        ok: true,
        result: result(),
        _meta: { runtimeId: 'mock-runtime' }
      })
    }
  }
}

const HOME_SCENARIO = {
  id: 'app-home',
  routes: ['/'],
  initialRoute: { pathname: '/' },
  mockOptions: { forkedChats: true, botItems: true },
  wrapHost: withArtifacts,
  allowedUnknownMethods: [
    'automation.list',
    'automation.runs',
    'bots.access.list',
    'bots.chats.own',
    'bots.groups.list',
    'native.sharedagents.act',
    'sharedAgents.phone.watch',
    'stats.summary',
    'worktree.lineageList'
  ],
  async run({ page, calls, settle }) {
    const visible = (locator) => locator.locator('visible=true').first()
    const text = (words) => visible(page.getByText(words, { exact: true }))
    const tab = (name) => visible(page.getByRole('tab', { name: new RegExp(`^${name}`) }))
    const openTab = async (name, shown) => {
      await tab(name).click()
      await text(shown).waitFor()
      await settle()
    }
    const openFromMore = async (name, shown) => {
      await tab('More').click()
      await text('Done').waitFor()
      await settle()
      await text(name).click()
      await visible(page.getByText(shown)).waitFor()
      await settle()
    }
    await text('Pair a computer').waitFor()
    await openTab('Bots', 'Scout')
    await openTab('Threads', 'Claude Chat')
    await openTab('Workspaces', 'forks')
    await openTab('Feed', 'Pair a computer')
    await openFromMore('Usage', 'personal@example.com')
    await openFromMore('Automations', /newer version/)
    await openFromMore('Activity', 'You’re all caught up')
    await openFromMore('Artifacts', 'Launch dashboard')
    const opened = once(calls, 'native.link.open')
    await text('Launch dashboard').click()
    const [{ url }] = await opened
    if (url !== ARTIFACT_URL) {
      throw new Error(`The artifact opened ${url}`)
    }
  }
}

// Each of these is a page of its own in the app, so each starts from its own document.
const SETTINGS_SCREENS = [
  { pathname: '/settings', shown: 'Default agent view' },
  { pathname: '/appearance-settings', shown: 'Compact folders' },
  { pathname: '/browser-settings', shown: 'Ask each time' },
  { pathname: '/native-chat-settings', shown: 'Line spacing' },
  {
    pathname: '/terminal-settings',
    shown: 'Predictive local echo',
    allowedUnknownMethods: ['terminal.getAutoRestoreFit']
  },
  { pathname: '/host-settings', shown: 'Remove computer', params: { id: 'mock-host' } },
  { pathname: '/terminal-font-settings', shown: 'Font and size' },
  { pathname: '/terminal-keys', shown: 'Shortcuts' },
  { pathname: '/notifications', shown: 'Only when an agent needs me' },
  { pathname: '/voice-settings', shown: 'Transcribe on' },
  { pathname: '/about', shown: 'Check for updates' }
]

export const APP_PAGE_SCENARIOS = [
  HOME_SCENARIO,
  ...SETTINGS_SCREENS.map(({ pathname, shown, params, allowedUnknownMethods }) => ({
    id: `app-${pathname.slice(1)}`,
    routes: [pathname],
    initialRoute: { pathname, ...(params ? { params } : {}) },
    allowedUnknownMethods,
    async run({ page, settle }) {
      await page.getByText(shown, { exact: true }).locator('visible=true').first().waitFor()
      await settle()
      const failed = page.getByText(/^Could(n’t| not) load/).locator('visible=true')
      if (await failed.count()) {
        throw new Error(await failed.first().innerText())
      }
    }
  }))
]

/** What the app tells its own page: one computer paired and connected. */
export function appPageFacts(host) {
  return {
    focused: true,
    computers: [
      {
        ...host,
        credentialStatus: 'ready',
        hasRelay: true,
        openedByAccount: false,
        removable: true
      }
    ],
    disconnected: [],
    returns: 0,
    settings: {
      appearance: 'system',
      language: 'system',
      version: '0.0.1',
      versionLabel: '0.0.1 (1)',
      appUpdate: { canCheck: true, checking: false, lastCheckedAt: null, available: null },
      phoneSpeech: true,
      account: { email: null, signedOut: false },
      credentialCleanup: { ids: [], storageUnreadable: false }
    }
  }
}
