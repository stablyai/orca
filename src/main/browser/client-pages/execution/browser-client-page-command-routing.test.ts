import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ORCA_BROWSER_BLANK_URL } from '../../../../shared/browser/browser-blank-page'
import type { BrowserClientHostCommandEvent } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { BrowserManager } from '../../guest-lifecycle/manager/browser-manager'
import {
  registerBrowserSessionSitePermissions,
  sessionBrowserSitePermissions
} from '../../site-settings/permissions/browser-site-permission-memory'
import { readBrowserExternalAppInitiator } from '../../guest-lifecycle/prompts/browser-external-app-attribution'
import { cancelBrowserPagePrompts } from '../../guest-lifecycle/prompts/browser-page-prompts'
import { resolveBrowserGuestDriveContentsWith } from '../../guest-lifecycle/prompts/browser-external-app-guest-state'
import { requestBrowserExternalAppLaunchForGuest } from '../../guest-lifecycle/prompts/browser-external-app-launch'
import { clearBrowserPageDrives } from '../../guest-lifecycle/prompts/browser-page-drive-expectations'
import { BrowserRouteWebContentsRegistry } from '../../routing/guest-authority/browser-route-webcontents-registry'
import { createBrowserClientPageGuestBinding } from '../lifecycle/browser-client-page-guest-binding'
import type { BrowserClientRetainedPage } from '../lifecycle/browser-client-page-retained-state'
import {
  configureBrowserClientPageAutomationRuntime,
  executeBrowserClientPageAutomation
} from './browser-client-page-automation-runtime'
import { createCommand, partition } from './browser-client-page-command-executor-test-harness'
import {
  routeBrowserClientPageCommand,
  type BrowserClientPageCommandRoute
} from './browser-client-page-command-routing'

const { openExternal, contentsById, contentsByFrame } = vi.hoisted(() => ({
  openExternal: vi.fn(async (_url: string) => {}),
  contentsById: new Map<number, Electron.WebContents>(),
  contentsByFrame: new Map<unknown, Electron.WebContents>()
}))

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  WebContentsView: class {},
  app: { getPath: () => tmpdir(), getApplicationNameForProtocol: () => 'Chat' },
  clipboard: { writeText: vi.fn() },
  shell: { openExternal },
  Menu: { buildFromTemplate: vi.fn() },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  webContents: {
    fromId: (id: number) => contentsById.get(id) ?? null,
    fromFrame: (frame: unknown) => contentsByFrame.get(frame)
  }
}))

const SITE = 'https://chat.example.com'
const LINK = 'chat://open?channel=general'
const PAGE = 'page-a'
const GENERATION = 7
const RENDERER_ID = 11
const GUEST_ID = 41
// Past the window in which a click still counts as the one that asked.
const AFTER_INPUT_MS = 1_100

type Guest = Electron.WebContents & EventEmitter
/** Stands in for an Electron session, which partitions and site permissions key by identity. */
type SessionKey = { readonly partition: string }

/** The webview this desktop shows the paired server's page in, blank until the server loads it. */
function createGuest(session: SessionKey): Guest {
  const emitter = new EventEmitter()
  let url = ORCA_BROWSER_BLANK_URL
  const mainFrame = { origin: SITE, parent: null, isDestroyed: () => false }
  Object.assign(emitter, {
    id: GUEST_ID,
    session,
    mainFrame,
    hostWebContents: { id: RENDERER_ID },
    debugger: new EventEmitter(),
    getType: () => 'webview',
    getURL: () => url,
    getTitle: () => 'Chat',
    isDestroyed: () => false,
    isLoading: () => false,
    isLoadingMainFrame: () => false,
    isCurrentlyAudible: () => false,
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    setWindowOpenHandler: () => {},
    setWebRTCIPHandlingPolicy: () => {},
    send: vi.fn(),
    close: vi.fn(),
    // The landing page's own main frame asks for the app as it loads.
    loadURL: async (next: string) => {
      url = next
      pageAsks()
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the route registry, guest policies, drive marks and launches only call the members set above.
  const guest = emitter as unknown as Guest
  contentsById.set(GUEST_ID, guest)
  contentsByFrame.set(mainFrame, guest)
  return guest
}

/** The desktop window whose renderer shows the page's webview. */
function createRenderer(): void {
  const renderer = Object.assign(new EventEmitter(), {
    id: RENDERER_ID,
    getType: () => 'window',
    isDestroyed: () => false,
    send: vi.fn()
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: prompt targets read only the window's id, liveness and send.
  contentsById.set(RENDERER_ID, renderer as unknown as Electron.WebContents)
}

let manager: BrowserManager
let guest: Guest
let route: BrowserClientPageCommandRoute

function pageAsks(): void {
  vi.advanceTimersByTime(AFTER_INPUT_MS)
  requestBrowserExternalAppLaunchForGuest(manager, guest, LINK, {
    kind: 'will-navigate',
    isMainFrame: true,
    initiator: readBrowserExternalAppInitiator(guest.mainFrame, guest)
  })
}

function desktopClick(): void {
  guest.emit('before-mouse-event', {}, { type: 'mouseDown' })
}

const launches = (): number => openExternal.mock.calls.length

function serverCommand(
  command: { type: 'navigate'; url: string } | { type: 'automation'; method: string }
): BrowserClientHostCommandEvent {
  const body =
    command.type === 'navigate' ? command : { ...command, params: { element: '@e1' }, agent: true }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a command event whose command is one the protocol defines.
  return createCommand('navigate', { command: body } as Partial<BrowserClientHostCommandEvent>)
}

const send = (event: BrowserClientHostCommandEvent): Promise<unknown> =>
  routeBrowserClientPageCommand(route, event, new AbortController().signal)

describe('commands a paired server sends to a page this desktop shows', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    openExternal.mockClear()
    manager = new BrowserManager()
    resolveBrowserGuestDriveContentsWith(
      (id) => contentsById.get(id) ?? null,
      (id) => manager.getTabIdForWebContentsId(id)
    )
    const session: SessionKey = { partition }
    const partitionBySession = new Map<unknown, string>([[session, partition]])
    const memory = sessionBrowserSitePermissions(partition)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: site permissions are keyed by session identity only.
    registerBrowserSessionSitePermissions(session as unknown as Electron.Session, memory)
    memory.set(SITE, ['external-app:chat'], 'allow')
    guest = createGuest(session)
    manager.attachGuestPolicies(guest)

    // The page as the executor retains it once the server created it on this desktop.
    const routeWebContents = new BrowserRouteWebContentsRegistry({
      getPartitionForSession: (guestSession) => partitionBySession.get(guestSession) ?? null,
      getPreparedPageAuthority: () => Symbol.for('prepared-page-authority'),
      retirePreparedPage: () => false,
      retirePreparedPagesOwnedByRenderer: () => 0
    })
    const registration = {
      partition,
      browserPageId: PAGE,
      pageHostGeneration: GENERATION,
      rendererWebContentsId: RENDERER_ID,
      webContentsId: GUEST_ID
    }
    expect(routeWebContents.attachGuest(guest)).toBe(true)
    expect(routeWebContents.registerGuest(registration)).toBe(true)
    const lifecycleClaim = routeWebContents.claimGuestLifecycle(registration)
    expect(lifecycleClaim).not.toBeNull()
    expect(routeWebContents.grantNavigation(registration)).toBe(true)
    // As the executor binds a page it created, so the desktop shows it as a tab.
    createRenderer()
    createBrowserClientPageGuestBinding(manager).bind({
      registration,
      browserProfileId: 'profile-a'
    })
    // The agent's RPC reaches the page; the click it carries makes the page ask for the app.
    configureBrowserClientPageAutomationRuntime({
      browserManager: manager,
      getAgentBrowserBridge: () => null,
      executeRpc: async () => {
        pageAsks()
        return { clicked: true }
      }
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: navigate and automation routing read only these members.
    const page = {
      generation: GENERATION,
      // The authority the server created it under, which its later commands carry.
      inventory: {
        ...serverCommand({ type: 'navigate', url: SITE }),
        browserProfileId: 'profile-a',
        currentUrl: ORCA_BROWSER_BLANK_URL
      },
      registration,
      lifecycleClaim,
      renderer: { rendererWebContentsId: RENDERER_ID, isCurrent: () => true },
      retiring: null,
      reconciling: false
    } as unknown as BrowserClientRetainedPage
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: navigate and automation routing read only these members.
    route = {
      dependencies: { routeWebContents, executeAutomation: executeBrowserClientPageAutomation },
      pages: new Map([[PAGE, page]]),
      initializers: { has: () => false }
    } as unknown as BrowserClientPageCommandRoute
  })

  afterEach(() => {
    cancelBrowserPagePrompts(PAGE)
    manager.unregisterAll()
    clearBrowserPageDrives()
    contentsById.clear()
    contentsByFrame.clear()
    vi.useRealTimers()
  })

  it('make the page ask before it opens an app, until the desktop user’s own input', async () => {
    await send(serverCommand({ type: 'navigate', url: `${SITE}/landing` }))
    expect(launches()).toBe(0)
    desktopClick()
    pageAsks()
    expect(launches()).toBe(1)

    // The server's next command marks the page again before the click it carries lands.
    await send(serverCommand({ type: 'automation', method: 'browser.click' }))
    expect(launches()).toBe(1)
    desktopClick()
    pageAsks()
    expect(launches()).toBe(2)
  })
})
