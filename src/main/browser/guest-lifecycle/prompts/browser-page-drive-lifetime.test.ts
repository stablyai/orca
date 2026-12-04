import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserManager } from '../manager/browser-manager'
import { runWithActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import { LOCAL_CLI_RPC_CALLER } from '../../../runtime/rpc/callers/rpc-caller-identity'
import {
  registerBrowserSessionSitePermissions,
  sessionBrowserSitePermissions
} from '../../site-settings/permissions/browser-site-permission-memory'
import { readBrowserExternalAppInitiator } from './browser-external-app-attribution'
import { cancelBrowserPagePrompts } from './browser-page-prompts'
import {
  noteCdpProxyPageCommand,
  resolveBrowserGuestDriveContentsWith
} from './browser-external-app-guest-state'
import { requestBrowserExternalAppLaunchForGuest } from './browser-external-app-launch'
import {
  clearBrowserPageDrives,
  expectBrowserPageDrive,
  forgetExpectedBrowserPageDrive,
  MAX_EXPECTED_BROWSER_PAGES
} from './browser-page-drive-expectations'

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
const PAGE = 'page-1'
// Past the window in which a click still counts as the one that asked.
const AFTER_INPUT_MS = 1_100

type Contents = Electron.WebContents & EventEmitter & { destroy: () => void }
/** Stands in for an Electron session, which site permissions key by identity alone. */
type SessionKey = { readonly label: string }

function contents(id: number, type: 'webview' | 'window', session: SessionKey): Contents {
  const emitter = new EventEmitter()
  let destroyed = false
  const mainFrame = { origin: SITE, parent: null, isDestroyed: () => destroyed }
  Object.assign(emitter, {
    id,
    session,
    mainFrame,
    debugger: new EventEmitter(),
    getType: () => type,
    getURL: () => `${SITE}/landing`,
    getTitle: () => 'Chat',
    isDestroyed: () => destroyed,
    isLoading: () => false,
    isLoadingMainFrame: () => false,
    isCurrentlyAudible: () => false,
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    setWindowOpenHandler: () => {},
    send: vi.fn(),
    destroy: () => {
      destroyed = true
      emitter.emit('destroyed')
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration, policies and launches only call the members set above.
  const created = emitter as unknown as Contents
  contentsById.set(id, created)
  contentsByFrame.set(mainFrame, created)
  return created
}

let manager: BrowserManager
let renderer: Contents
let session: SessionKey
let nextId = 100

/** A guest the renderer mounts for the page, attached and registered as the desktop does it. */
function mountGuest(pageId = PAGE): Contents {
  const guest = contents(nextId++, 'webview', session)
  manager.attachGuestPolicies(guest)
  expect(
    manager.registerGuest({
      browserPageId: pageId,
      webContentsId: guest.id,
      rendererWebContentsId: renderer.id
    })
  ).toBe(true)
  return guest
}

/** The renderer recreating the page's webview: the old guest goes, a new one registers. */
function replaceGuest(old: Contents): Contents {
  manager.unregisterGuest(PAGE, 'guest-destroyed')
  old.destroy()
  return mountGuest()
}

/** The landing page's own main frame asks for the app as it loads. */
function loadAsks(guest: Contents): void {
  vi.advanceTimersByTime(AFTER_INPUT_MS)
  requestBrowserExternalAppLaunchForGuest(manager, guest, LINK, {
    kind: 'will-navigate',
    isMainFrame: true,
    initiator: readBrowserExternalAppInitiator(guest.mainFrame, guest)
  })
}

function desktopClick(guest: Contents): void {
  guest.emit('before-mouse-event', {}, { type: 'mouseDown' })
}

const launches = (): number => openExternal.mock.calls.length

function openingSlotsInUse(): number {
  const probes: string[] = []
  for (let id = expectBrowserPageDrive(AGENT); id !== null; id = expectBrowserPageDrive(AGENT)) {
    probes.push(id)
  }
  probes.forEach(forgetExpectedBrowserPageDrive)
  return MAX_EXPECTED_BROWSER_PAGES - probes.length
}

const AGENT = { agentOpened: true, cdpProxy: false }

describe('a driven page keeps its mark across the guests that show it', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    openExternal.mockClear()
    manager = new BrowserManager()
    resolveBrowserGuestDriveContentsWith(
      (id) => contentsById.get(id) ?? null,
      (id) => manager.getTabIdForWebContentsId(id)
    )
    session = { label: `session-${nextId}` }
    const memory = sessionBrowserSitePermissions(`partition-${nextId}`)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: site permissions are keyed by session identity only.
    registerBrowserSessionSitePermissions(session as unknown as Electron.Session, memory)
    memory.set(SITE, ['external-app:chat'], 'allow')
    renderer = contents(nextId++, 'window', { label: 'renderer' })
  })

  afterEach(() => {
    cancelBrowserPagePrompts(PAGE)
    manager.unregisterAll()
    clearBrowserPageDrives()
    contentsById.clear()
    contentsByFrame.clear()
    vi.useRealTimers()
  })

  it('asks on a runtime-opened tab after its webview is recreated, until the desktop user’s input', () => {
    // As the runtime does: name the tab before the renderer creates it.
    expect(expectBrowserPageDrive(AGENT, PAGE)).toBe(PAGE)
    const first = mountGuest()
    loadAsks(first)
    expect(launches()).toBe(0)

    const second = replaceGuest(first)
    loadAsks(second)
    expect(launches()).toBe(0)
    const third = replaceGuest(second)
    loadAsks(third)
    expect(launches()).toBe(0)

    desktopClick(third)
    loadAsks(third)
    expect(launches()).toBe(1)
    // Released for the page, so its next guest opens the app too.
    const fourth = replaceGuest(third)
    loadAsks(fourth)
    expect(launches()).toBe(2)
  })

  it('asks on a runtime-opened tab whose new webview registers before the old one goes', () => {
    expect(expectBrowserPageDrive(AGENT, PAGE)).toBe(PAGE)
    const first = mountGuest()
    // The page's next guest takes it over while the old one is still registered.
    const second = mountGuest()
    first.destroy()
    loadAsks(second)
    expect(launches()).toBe(0)
    desktopClick(second)
    loadAsks(second)
    expect(launches()).toBe(1)
  })

  it('asks on a page a raw CDP client or an agent reached, after its webview is recreated', async () => {
    const cdpDriven = mountGuest()
    noteCdpProxyPageCommand(cdpDriven)
    const afterCdp = replaceGuest(cdpDriven)
    loadAsks(afterCdp)
    expect(launches()).toBe(0)
    desktopClick(afterCdp)

    // An agent command leads the page; its lead outlives the command until the user's input.
    const lease = runWithActiveRpcCaller(LOCAL_CLI_RPC_CALLER, () =>
      manager.beginAgentCommand(PAGE)
    )
    await lease.run(async () => {})
    vi.advanceTimersByTime(60_000)
    const afterAgent = replaceGuest(afterCdp)
    loadAsks(afterAgent)
    expect(launches()).toBe(0)
    desktopClick(afterAgent)
    loadAsks(afterAgent)
    expect(launches()).toBe(1)
  })

  it('forgets the mark once the page closes, including a tab closed before it ever registered', () => {
    expect(expectBrowserPageDrive(AGENT, PAGE)).toBe(PAGE)
    mountGuest()
    manager.unregisterGuest(PAGE, 'page-closed')
    // A page later opened under the same id is the desktop user's own.
    const reopened = mountGuest()
    loadAsks(reopened)
    expect(launches()).toBe(1)

    for (let i = 0; i < MAX_EXPECTED_BROWSER_PAGES + 10; i++) {
      const pageId = expectBrowserPageDrive(AGENT)
      expect(pageId).not.toBeNull()
      manager.unregisterGuest(pageId!, 'page-closed')
    }
    expect(openingSlotsInUse()).toBe(0)
  })
})
