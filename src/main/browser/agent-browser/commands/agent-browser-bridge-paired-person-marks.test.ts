import type * as BrowserErrorTypes from '../../browser-error'
import type * as ExtensionPageStart from '../../extensions/profile-sessions/browser-extension-page-start'
import type * as FileChooser from '../../cdp/input/guest-file-chooser'
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import { runWithActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import {
  DESKTOP_RPC_CALLER,
  type RpcCallerIdentity
} from '../../../runtime/rpc/callers/rpc-caller-identity'
import {
  browserGuestDrive,
  releaseBrowserGuestDrive
} from '../../guest-lifecycle/prompts/browser-external-app-guest-state'
import { readBrowserExternalAppInitiator } from '../../guest-lifecycle/prompts/browser-external-app-attribution'
import { requestBrowserExternalAppLaunchForGuest } from '../../guest-lifecycle/prompts/browser-external-app-launch'
import { cancelBrowserPagePrompts } from '../../guest-lifecycle/prompts/browser-page-prompts'
import {
  registerBrowserSessionSitePermissions,
  sessionBrowserSitePermissions
} from '../../site-settings/permissions/browser-site-permission-memory'

const {
  execFileMock,
  webContentsFromIdMock,
  existsSyncMock,
  readFileSyncMock,
  stdinWrites,
  openExternal,
  contentsByFrame
} = vi.hoisted(() => ({
  execFileMock: vi.fn(),
  webContentsFromIdMock: vi.fn(),
  existsSyncMock: vi.fn(() => false),
  readFileSyncMock: vi.fn(() => Buffer.from('')),
  stdinWrites: new Array<string>(),
  openExternal: vi.fn(async (_url: string) => {}),
  contentsByFrame: new Map<unknown, unknown>()
}))
/** What happens while a command waits for the page's extensions, or for its file picker hold. */
type CommandWaits = Record<'extensions' | 'chooser', (() => Promise<void>) | null>
const waits = vi.hoisted(() => {
  const none: CommandWaits = { extensions: null, chooser: null }
  return none
})

vi.mock('child_process', () => ({ execFile: execFileMock }))
vi.mock('fs', () => ({
  existsSync: existsSyncMock,
  readFileSync: readFileSyncMock,
  accessSync: vi.fn(),
  chmodSync: vi.fn(),
  constants: { X_OK: 1 }
}))
vi.mock('os', () => ({ platform: () => 'darwin', arch: () => 'arm64' }))
vi.mock('electron', () => {
  return {
    app: {
      getPath: vi.fn(() => '/app'),
      getAppPath: vi.fn(() => '/project'),
      isPackaged: false,
      getApplicationNameForProtocol: () => 'Chat'
    },
    BrowserWindow: { fromWebContents: () => null },
    shell: { openExternal },
    webContents: {
      fromId: webContentsFromIdMock,
      fromFrame: (frame: unknown) => contentsByFrame.get(frame)
    }
  }
})
const { CdpWsProxyMock } = vi.hoisted(() => {
  const instances: unknown[] = []
  const MockClass = vi.fn().mockImplementation(function (
    this: Record<string, unknown>,
    _wc: unknown
  ) {
    this._wc = _wc
    this.start = vi.fn(async () => 'ws://127.0.0.1:9222')
    this.stop = vi.fn(async () => {})
    this.getPort = vi.fn(() => 9222)
    instances.push(this)
  })
  return { CdpWsProxyMock: Object.assign(MockClass, { instances }) }
})

vi.mock('../../cdp/transport/cdp-ws-proxy', () => ({
  CdpWsProxy: CdpWsProxyMock
}))
vi.mock('../../browser-error', () => ({
  BrowserError: class BrowserError extends Error {
    code: string
    constructor(code: string, message: string) {
      super(message)
      this.code = code
    }
  }
}))

vi.mock('../../cdp/commands/cdp-bridge', async () => {
  const { BrowserError } = await vi.importMock<typeof BrowserErrorTypes>('../../browser-error')
  return { BrowserError }
})

// Each wait runs what the test puts there, so the desktop user's input lands inside it.
vi.mock(
  '../../extensions/profile-sessions/browser-extension-page-start',
  async (importOriginal) => ({
    ...(await importOriginal<typeof ExtensionPageStart>()),
    whenBrowserExtensionsReadyForPage: () => waits.extensions?.() ?? null
  })
)
vi.mock('../../cdp/input/guest-file-chooser', async (importOriginal) => ({
  ...(await importOriginal<typeof FileChooser>()),
  withFileChooserBlocked: async <T>(_wc: unknown, run: () => Promise<T>): Promise<T> => {
    await waits.chooser?.()
    return run()
  }
}))

import { AgentBrowserBridge } from '../agent-browser-bridge'

import {
  type MockWebContents,
  mockBrowserManager,
  answerAgentBrowserCommands,
  mockWebContents,
  overrideBridgeWebContentsLookup,
  resetAgentBrowserBridgeMocks
} from '../testing/agent-browser-bridge-test-harness'

overrideBridgeWebContentsLookup(AgentBrowserBridge.prototype, webContentsFromIdMock)

// A person on a paired device: its pairing claims no agent, so no agent lead marks the page, and
// its navigation reaches the page without the CDP proxy, which marks what it drives.
const PAIRED_PERSON: RpcCallerIdentity = { kind: 'paired-device', deviceId: 'phone-1' }
const MARKED = { agentOpened: false, cdpProxy: true }
const SITE = 'https://chat.example.com'
const LINK = 'chat://open?channel=general'
const PAGE_ID = 'tab-1'

/** What a navigation found as it reached its guest, and what the page's ask for the app did. */
type Reached = { guest: number; mark: unknown; launched: boolean; prompted: boolean }

let nextGuestId = 500

function electronContents(page: MockWebContents): Electron.WebContents {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: marks and launch requests read only the members each page sets.
  return page as unknown as Electron.WebContents
}

describe('a paired device’s person navigating a tab this desktop shows', () => {
  let bridge: AgentBrowserBridge
  let tabs: Map<string, number>
  let reached: Reached[]
  /** A load that waits here stands for a slow command ahead in the page's queue. */
  let holdNextLoad: Promise<void> | null
  const pages = new Map<number, MockWebContents & { destroy: () => void }>()
  const renderer = { send: vi.fn(), isDestroyed: () => false, on: vi.fn(), off: vi.fn() }
  const manager = {
    isAgentLedGuest: () => false,
    isAgentLeadingGuest: () => false,
    isAgentCommandRunningForGuest: () => false,
    resolvePagePromptTarget: () => ({
      browserPageId: PAGE_ID,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prompts only send to the renderer and check it is alive.
      renderer: renderer as unknown as Electron.WebContents
    })
  }
  const prompts = (): number =>
    renderer.send.mock.calls.filter(([channel]) => channel === 'browser:page-prompt-requested')
      .length

  /** The landing page's own main frame asks for the app as it loads; the site is always allowed. */
  function asksForApp(page: MockWebContents): void {
    const launches = openExternal.mock.calls.length
    const asked = prompts()
    const guest = electronContents(page)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: attribution reads only origin, parent and identity.
    const frame = (page as unknown as { mainFrame: Electron.WebFrameMain }).mainFrame
    requestBrowserExternalAppLaunchForGuest(manager, guest, LINK, {
      kind: 'will-navigate',
      isMainFrame: true,
      initiator: readBrowserExternalAppInitiator(frame, guest)
    })
    reached.push({
      guest: page.id,
      mark: browserGuestDrive(guest),
      launched: openExternal.mock.calls.length > launches,
      prompted: prompts() > asked
    })
  }

  function makePage(): MockWebContents & { destroy: () => void } {
    const base = mockWebContents(nextGuestId++, `${SITE}/a`)
    const load = base.loadURL.getMockImplementation()
    const finished: (() => void)[] = []
    const destroyed: (() => void)[] = []
    const session = { label: `session-${base.id}` }
    const memory = sessionBrowserSitePermissions(`partition-${base.id}`)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: site permissions are keyed by session identity only.
    registerBrowserSessionSitePermissions(session as unknown as Electron.Session, memory)
    memory.set(SITE, ['external-app:chat'], 'allow')
    const mainFrame = { origin: SITE, parent: null, isDestroyed: () => false }
    const page = Object.assign(base, {
      session,
      mainFrame,
      off: vi.fn(),
      once: vi.fn((event: string, listener: () => void) => {
        if (event === 'did-finish-load') {
          finished.push(listener)
        } else if (event === 'destroyed') {
          destroyed.push(listener)
        }
      }),
      navigationHistory: {
        canGoBack: () => true,
        canGoForward: () => false,
        goBack: () => {
          asksForApp(page)
          for (const done of finished.splice(0)) {
            done()
          }
        }
      },
      // Its mark is module state the next test file in this worker shares.
      destroy: () => destroyed.splice(0).forEach((listener) => listener())
    })
    page.loadURL.mockImplementation(async (url: string) => {
      const hold = holdNextLoad
      holdNextLoad = null
      if (hold) {
        await hold
      } else {
        asksForApp(page)
      }
      await load?.(url)
    })
    contentsByFrame.set(mainFrame, page)
    pages.set(page.id, page)
    return page
  }

  /** Runs a slow desktop command on the page, returning what lets it finish. */
  function holdQueueWithDesktopGoto(): { release: () => void; done: Promise<unknown> } {
    let release = (): void => {}
    holdNextLoad = new Promise<void>((resolve) => (release = resolve))
    const done = runWithActiveRpcCaller(DESKTOP_RPC_CALLER, () =>
      bridge.goto(`${SITE}/slow`, undefined, PAGE_ID, { reportEffects: false })
    ).catch(() => {})
    return { release, done }
  }

  const pairedGoto = (): Promise<unknown> =>
    runWithActiveRpcCaller(PAIRED_PERSON, () =>
      bridge.goto(`${SITE}/b`, undefined, PAGE_ID, { reportEffects: false })
    )

  beforeEach(() => {
    resetAgentBrowserBridgeMocks({
      webContentsFromIdMock,
      existsSyncMock,
      readFileSyncMock,
      stdinWrites,
      cdpWsProxyInstances: CdpWsProxyMock.instances
    })
    openExternal.mockClear()
    renderer.send.mockClear()
    reached = []
    holdNextLoad = null
    waits.extensions = null
    waits.chooser = null
    webContentsFromIdMock.mockImplementation((id: number) => pages.get(id) ?? null)
    tabs = new Map([[PAGE_ID, makePage().id]])
    bridge = new AgentBrowserBridge(mockBrowserManager(tabs))
  })

  afterEach(() => {
    cancelBrowserPagePrompts(PAGE_ID)
    for (const page of pages.values()) {
      page.destroy()
    }
    pages.clear()
    contentsByFrame.clear()
  })

  it('marks the page before goto loads anything, so what it loads cannot open an app unasked', async () => {
    await pairedGoto()
    expect(reached).toEqual([
      { guest: tabs.get(PAGE_ID), mark: MARKED, launched: false, prompted: true }
    ])
  })

  it('marks the page before it goes back in its history', async () => {
    await runWithActiveRpcCaller(PAIRED_PERSON, () => bridge.back(undefined, PAGE_ID))
    expect(reached).toMatchObject([{ mark: MARKED, launched: false, prompted: true }])
  })

  it('marks it again as it runs when the desktop user’s input cleared it while it waited', async () => {
    const ahead = holdQueueWithDesktopGoto()
    const navigation = pairedGoto()
    const guest = electronContents(pages.get(tabs.get(PAGE_ID)!)!)
    expect(browserGuestDrive(guest)).toEqual(MARKED)
    // The desktop user's activating input frees the page from its drivers.
    releaseBrowserGuestDrive(guest)
    expect(browserGuestDrive(guest)).toBeNull()
    ahead.release()
    await Promise.all([ahead.done, navigation])
    expect(reached).toEqual([{ guest: guest.id, mark: MARKED, launched: false, prompted: true }])
  })

  it('marks the guest that took the page while it waited, not only the one it was queued for', async () => {
    const ahead = holdQueueWithDesktopGoto()
    const navigation = pairedGoto()
    const replacement = makePage()
    tabs.set(PAGE_ID, replacement.id)
    ahead.release()
    await Promise.all([ahead.done, navigation])
    expect(reached).toEqual([
      { guest: replacement.id, mark: MARKED, launched: false, prompted: true }
    ])
  })

  /** The desktop user's activating input, landing while the command waits. */
  const desktopInputMeanwhile = (): (() => Promise<void>) => async () => {
    const guest = electronContents(pages.get(tabs.get(PAGE_ID)!)!)
    expect(browserGuestDrive(guest)).toEqual(MARKED)
    releaseBrowserGuestDrive(guest)
    expect(browserGuestDrive(guest)).toBeNull()
  }

  it('marks the page again after goto waits for its extensions, right before it loads', async () => {
    waits.extensions = desktopInputMeanwhile()
    await pairedGoto()
    expect(reached).toEqual([
      { guest: tabs.get(PAGE_ID), mark: MARKED, launched: false, prompted: true }
    ])
  })

  it('marks the page again after the file picker hold starts, right before the click', async () => {
    waits.chooser = desktopInputMeanwhile()
    const page = pages.get(tabs.get(PAGE_ID)!)!
    answerAgentBrowserCommands(execFileMock, stdinWrites, (command, cb) => {
      // The click's link asks for the app as it lands.
      if (command.includes('click')) {
        asksForApp(page)
      }
      cb(null, JSON.stringify({ success: true, data: {} }), '')
    })
    await runWithActiveRpcCaller(PAIRED_PERSON, () => bridge.click('#open', undefined, PAGE_ID))
    expect(reached).toEqual([{ guest: page.id, mark: MARKED, launched: false, prompted: true }])
  })

  it('leaves the desktop’s own navigation unmarked, so its always-allowed app opens', async () => {
    await runWithActiveRpcCaller(DESKTOP_RPC_CALLER, () =>
      bridge.goto(`${SITE}/b`, undefined, PAGE_ID, { reportEffects: false })
    )
    await runWithActiveRpcCaller(DESKTOP_RPC_CALLER, () => bridge.back(undefined, PAGE_ID))
    expect(reached).toMatchObject([{ mark: null, launched: true, prompted: false }, { mark: null }])
  })
})
