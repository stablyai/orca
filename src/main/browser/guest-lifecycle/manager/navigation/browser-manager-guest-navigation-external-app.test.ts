import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserManager } from '../browser-manager'
import {
  registerBrowserSessionSitePermissions,
  sessionBrowserSitePermissions
} from '../../../site-settings/permissions/browser-site-permission-memory'
import { resolveBrowserGuestDriveContentsWith } from '../../prompts/browser-external-app-guest-state'
import { cancelBrowserPagePrompts } from '../../prompts/browser-page-prompts'
import { clearBrowserPageDrives } from '../../prompts/browser-page-drive-expectations'

const { openExternal, contentsById, contentsByFrame } = vi.hoisted(() => ({
  openExternal: vi.fn(async (_url: string) => {}),
  contentsById: new Map<number, Electron.WebContents>(),
  contentsByFrame: new Map<unknown, Electron.WebContents>()
}))

// Only Electron stands in: frames and contents by id, the OS handler, and the launch itself.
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

type Contents = Electron.WebContents & EventEmitter
type Frame = { origin: string; parent: Frame | null; isDestroyed: () => boolean }
/** Stands in for an Electron session, which site permissions key by identity alone. */
type SessionKey = { readonly label: string }

let nextId = 100
let manager: BrowserManager
let guest: Contents

function contents(type: 'webview' | 'window', session: SessionKey): Contents {
  const emitter = new EventEmitter()
  const mainFrame: Frame = { origin: SITE, parent: null, isDestroyed: () => false }
  Object.assign(emitter, {
    id: nextId++,
    session,
    mainFrame,
    debugger: new EventEmitter(),
    getType: () => type,
    getURL: () => `${SITE}/landing`,
    getTitle: () => 'Chat',
    isDestroyed: () => false,
    isLoading: () => false,
    isLoadingMainFrame: () => false,
    isCurrentlyAudible: () => false,
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    setWindowOpenHandler: () => {},
    send: vi.fn()
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration, policies and launches only call the members set above.
  const created = emitter as unknown as Contents
  contentsById.set(created.id, created)
  contentsByFrame.set(mainFrame, created)
  return created
}

function navigationEvent(isMainFrame: boolean, initiator: unknown) {
  return { preventDefault: vi.fn(), isMainFrame, initiator, frame: initiator }
}

/** The tab's page sets its location to the app link, from the frame `initiator`. */
function navigates(isMainFrame: boolean, initiator: unknown): void {
  vi.advanceTimersByTime(AFTER_INPUT_MS)
  guest.emit('will-navigate', navigationEvent(isMainFrame, initiator), LINK)
}

/** A load the page's frame started is redirected by its server to the app link. */
function redirects(isMainFrame: boolean, initiator: unknown): void {
  vi.advanceTimersByTime(AFTER_INPUT_MS)
  guest.emit('will-redirect', navigationEvent(isMainFrame, initiator), LINK, false, isMainFrame)
}

const launches = (): number => openExternal.mock.calls.length
const prompts = (renderer: Contents): number =>
  vi
    .mocked(renderer.send)
    .mock.calls.filter(([channel]) => channel === 'browser:page-prompt-requested').length

describe('a desktop tab’s navigation to an app it is always allowed to open', () => {
  let renderer: Contents

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
    openExternal.mockClear()
    manager = new BrowserManager()
    resolveBrowserGuestDriveContentsWith(
      (id) => contentsById.get(id) ?? null,
      (id) => manager.getTabIdForWebContentsId(id)
    )
    const session: SessionKey = { label: `session-${nextId}` }
    const memory = sessionBrowserSitePermissions(`partition-${nextId}`)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: site permissions are keyed by session identity only.
    registerBrowserSessionSitePermissions(session as unknown as Electron.Session, memory)
    memory.set(SITE, ['external-app:chat'], 'allow')
    renderer = contents('window', { label: 'renderer' })
    // As the desktop attaches and registers the tab's webview.
    guest = contents('webview', session)
    manager.attachGuestPolicies(guest)
    expect(
      manager.registerGuest({
        browserPageId: PAGE,
        webContentsId: guest.id,
        rendererWebContentsId: renderer.id
      })
    ).toBe(true)
  })

  afterEach(() => {
    cancelBrowserPagePrompts(PAGE)
    manager.unregisterAll()
    clearBrowserPageDrives()
    contentsById.clear()
    contentsByFrame.clear()
    vi.useRealTimers()
  })

  it('opens it when the tab’s own main frame navigates there', () => {
    navigates(true, guest.mainFrame)
    expect(launches()).toBe(1)
    expect(prompts(renderer)).toBe(0)
  })

  it('asks when a redirect, not the page, takes the tab there', () => {
    redirects(true, guest.mainFrame)
    expect(launches()).toBe(0)
    expect(prompts(renderer)).toBe(1)
  })

  it('asks when a subframe navigates there, even one the main frame started', () => {
    navigates(false, guest.mainFrame)
    expect(launches()).toBe(0)
    expect(prompts(renderer)).toBe(1)
  })

  it('asks when another frame of the same site drives the tab’s main frame there', () => {
    const foreign: Frame = { origin: SITE, parent: null, isDestroyed: () => false }
    navigates(true, foreign)
    expect(launches()).toBe(0)
    expect(prompts(renderer)).toBe(1)
  })
})
