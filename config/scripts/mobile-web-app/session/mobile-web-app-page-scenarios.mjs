import { once } from 'node:events'
import { readFileSync } from 'node:fs'

const en = JSON.parse(
  readFileSync(new URL('../../../../mobile/src/i18n/locales/en.json', import.meta.url), 'utf8')
)
/** The app's words by key, so rewording a screen does not fail its scenario. */
const words = (key) => key.split('.').reduce((at, part) => at[part], en)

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
    'mobileAnnouncements.seen',
    'native.sharedagents.act',
    'sharedAgents.phone.watch',
    'stats.summary',
    'updater.getStatus',
    'worktree.lineageList'
  ],
  async run({ page, calls, settle }) {
    const visible = (locator) => locator.locator('visible=true').first()
    const text = (shown) => visible(page.getByText(shown, { exact: true }))
    const tab = (name) => visible(page.getByRole('tab', { name: new RegExp(`^${name}`) }))
    const openTab = async (name, shown) => {
      await tab(name).click()
      await text(shown).waitFor()
      await settle()
    }
    const openFromMore = async (name, shown) => {
      await tab(words('home.tabs.more')).click()
      await visible(page.getByRole('button', { name: words('common.done'), exact: true })).waitFor()
      await settle()
      await text(name).click()
      await visible(page.getByText(shown)).waitFor()
      await settle()
    }
    const pair = words('home.computers.pairComputer')
    await text(pair).waitFor()
    await openTab(words('home.tabs.bots'), 'Scout')
    await openTab(words('home.tabs.sessions'), 'Annotate capabilities')
    await openTab(words('homeSessions.segments.workspaces'), 'forks')
    await openTab(words('home.tabs.feed'), pair)
    await openFromMore(words('home.tabs.usage'), 'personal@example.com')
    await openFromMore(words('home.tabs.automations'), words('home.automationsTab.needsNewerOrca'))
    await openFromMore(words('home.tabs.activity'), words('activity.empty.caughtUp'))
    await openFromMore(words('home.more.artifacts'), 'Launch dashboard')
    const opened = once(calls, 'notify.navigate')
    await text('Launch dashboard').click()
    const [{ href }] = await opened
    const screen = new URL(href, 'app://orca')
    if (screen.pathname !== '/artifact' || screen.searchParams.get('url') !== ARTIFACT_URL) {
      throw new Error(`The artifact opened ${href}`)
    }
  }
}

// Each of these is a page of its own in the app, so each starts from its own document.
const SETTINGS_SCREENS = [
  { pathname: '/settings', shown: 'settings.defaultAgentView.title' },
  { pathname: '/appearance-settings', shown: 'settings.appearance.files.compactFolders' },
  { pathname: '/browser-settings', shown: 'settings.browserSettingsScreen.askEachTime' },
  { pathname: '/native-chat-settings', shown: 'settings.nativeChatText.lineSpacing' },
  {
    pathname: '/terminal-settings',
    shown: 'app.terminalSettings.predictiveEcho',
    allowedUnknownMethods: ['terminal.getAutoRestoreFit']
  },
  { pathname: '/host-settings', shown: 'host.edit.removeComputer', params: { id: 'mock-host' } },
  { pathname: '/terminal-font-settings', shown: 'app.terminalSettings.fontAndSize' },
  { pathname: '/terminal-keys', shown: 'components.terminalToolbarSettings.shortcuts' },
  {
    pathname: '/notifications',
    shown: 'notifications.notificationDeliverySection.onlyWhenAgentNeedsInput'
  },
  { pathname: '/voice-settings', shown: 'settings.voiceSettingsScreen.dictation' },
  { pathname: '/about', shown: 'settings.appUpdateSettingsRows.checkUpdates' }
]

export const APP_PAGE_SCENARIOS = [
  HOME_SCENARIO,
  ...SETTINGS_SCREENS.map(({ pathname, shown, params, allowedUnknownMethods }) => ({
    id: `app-${pathname.slice(1)}`,
    routes: [pathname],
    initialRoute: { pathname, ...(params ? { params } : {}) },
    allowedUnknownMethods,
    async run({ page, settle }) {
      await page.getByText(words(shown), { exact: true }).locator('visible=true').first().waitFor()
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
