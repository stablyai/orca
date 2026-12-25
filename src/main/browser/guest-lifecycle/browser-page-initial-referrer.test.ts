import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL } from '../../../shared/browser/guest-lifecycle/browser-guest-noopener-navigation'
import {
  clearBrowserPageInitialReferrersForRenderer,
  mintBrowserPageInitialReferrer,
  resolveBrowserPageAttachReferrer
} from './browser-page-initial-referrer'
import {
  admitBrowserPageAttach,
  associateBrowserPageAttach,
  deferBrowserPageAttach,
  prepareBrowserPageAttach,
  startBrowserPageAttach
} from './browser-page-attach'
import { closeBrowserMemoryPage } from './browser-page-memory'
import { pages } from './browser-page-memory-state'
import { browserManager as manager } from './manager/browser-manager'
import type { OffscreenBrowserTabOpenRequest } from './manager/browser-manager-state'

const webContentsById = new Map<number, Electron.WebContents>()

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  WebContentsView: class {},
  app: {
    getPath: () => '/downloads',
    isReady: () => false,
    on: vi.fn(),
    off: vi.fn(),
    userAgentFallback: 'Chrome/140'
  },
  clipboard: { writeText: vi.fn() },
  shell: { openExternal: vi.fn() },
  Menu: { buildFromTemplate: vi.fn() },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  session: {},
  webContents: { fromId: (id: number) => webContentsById.get(id) ?? null }
}))

type WindowOpenHandler = (
  details: Partial<Electron.HandlerDetails>
) => Electron.WindowOpenHandlerResponse

type FakeContents = Electron.WebContents & {
  sent: { channel: string; payload: unknown }[]
  loads: { url: string; options?: Electron.LoadURLOptions }[]
  restoreCalls: number[]
  openWindow: (details: Partial<Electron.HandlerDetails>) => Electron.WindowOpenHandlerResponse
}

function createFakeContents(
  id: number,
  type: 'webview' | 'window',
  hostId?: number,
  currentUrl = 'https://shop.example/search?q=1'
): FakeContents {
  const emitter = new EventEmitter()
  let windowOpenHandler: WindowOpenHandler | null = null
  const sent: { channel: string; payload: unknown }[] = []
  const loads: { url: string; options?: Electron.LoadURLOptions }[] = []
  const restoreCalls: number[] = []
  Object.assign(emitter, {
    id,
    sent,
    loads,
    restoreCalls,
    debugger: new EventEmitter(),
    mainFrame: { frameTreeNodeId: id, origin: 'https://shop.example', parent: null, frames: [] },
    hostWebContents: hostId === undefined ? null : { id: hostId },
    session: { id: 'session-1' },
    getType: () => type,
    getURL: () => currentUrl,
    getTitle: () => '',
    getUserAgent: () => 'Chrome/140',
    setUserAgent: () => {},
    isDestroyed: () => false,
    isCrashed: () => false,
    isLoading: () => false,
    isLoadingMainFrame: () => false,
    isCurrentlyAudible: () => false,
    navigationHistory: {
      canGoBack: () => false,
      canGoForward: () => false,
      getAllEntries: () => [],
      restore: () => {
        restoreCalls.push(1)
        emitter.emit('did-finish-load')
        return Promise.resolve()
      }
    },
    setWindowOpenHandler: (handler: WindowOpenHandler) => {
      windowOpenHandler = handler
    },
    openWindow: (details: Partial<Electron.HandlerDetails>) => {
      if (!windowOpenHandler) {
        throw new Error('windowOpenHandler not installed')
      }
      return windowOpenHandler(details)
    },
    send: (channel: string, payload: unknown) => {
      sent.push({ channel, payload })
    },
    loadURL: (url: string, options?: Electron.LoadURLOptions) => {
      loads.push(options ? { url, options } : { url })
      emitter.emit('did-finish-load')
      return Promise.resolve()
    },
    close: vi.fn()
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the Electron.WebContents members stubbed above are exercised.
  const contents = emitter as unknown as FakeContents
  webContentsById.set(id, contents)
  return contents
}

function readReferrerToken(sent: { channel: string; payload: unknown }[]): string | undefined {
  const payload = sent.find((e) => e.channel === 'browser:open-link-in-orca-tab')?.payload
  if (
    typeof payload === 'object' &&
    payload !== null &&
    'referrerToken' in payload &&
    typeof payload.referrerToken === 'string'
  ) {
    return payload.referrerToken
  }
  return undefined
}

const RENDERER_ID = 900
const PARTITION = 'persist:orca-browser'
const TARGET_URL = 'https://shop.example/rooms/123'
const REFERRER: Electron.Referrer = {
  url: 'https://shop.example/search?q=cabin',
  policy: 'strict-origin-when-cross-origin'
}

afterEach(() => {
  manager.unregisterAll()
  manager.setOffscreenTabOpener(null)
  clearBrowserPageInitialReferrersForRenderer(RENDERER_ID)
  for (const id of ['tab-opened', 'tab-retry', 'tab-restored', 'tab-different']) {
    closeBrowserMemoryPage(id)
  }
  webContentsById.clear()
})

describe('browser tab initial referrer round-trip', () => {
  it('preserves referrer for named noopener links and suppresses noreferrer, no-referrer, and file: cases', () => {
    const renderer = createFakeContents(RENDERER_ID, 'window')
    const opener = createFakeContents(100, 'webview', RENDERER_ID)
    manager.attachGuestPolicies(opener)
    manager.registerGuest({
      browserPageId: 'page-opener',
      webContentsId: opener.id,
      rendererWebContentsId: renderer.id
    })

    // 1. Named foreground same-origin GET with rel="noopener" (no noreferrer)
    opener.emit('before-mouse-event', {}, { type: 'mouseUp', button: 'left' })
    opener.emit(
      'ipc-message',
      { senderFrame: opener.mainFrame },
      BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL,
      { kind: 'link', url: TARGET_URL, target: 'listing_123', suppressReferrer: false }
    )
    expect(
      opener.openWindow({
        url: TARGET_URL,
        frameName: 'listing_123',
        disposition: 'foreground-tab',
        features: '',
        referrer: REFERRER
      })
    ).toEqual({ action: 'deny' })

    const referrerToken = readReferrerToken(renderer.sent)
    expect(referrerToken).toEqual(expect.any(String))

    // Main token lease is bound to renderer + target URL and rejects concurrent reuse
    expect(
      resolveBrowserPageAttachReferrer(referrerToken, RENDERER_ID + 1, TARGET_URL, false)
        .httpReferrer
    ).toBeUndefined()
    expect(
      resolveBrowserPageAttachReferrer(referrerToken, RENDERER_ID, 'https://other.example/', false)
        .httpReferrer
    ).toBeUndefined()
    const firstLease = resolveBrowserPageAttachReferrer(
      referrerToken,
      RENDERER_ID,
      TARGET_URL,
      false
    )
    expect(firstLease.httpReferrer).toEqual(REFERRER)
    // Concurrent preparePageAttach while firstLease is in flight must not obtain the same referrer
    expect(
      resolveBrowserPageAttachReferrer(referrerToken, RENDERER_ID, TARGET_URL, false).httpReferrer
    ).toBeUndefined()

    const marker = prepareBrowserPageAttach(
      'tab-opened',
      RENDERER_ID,
      PARTITION,
      TARGET_URL,
      false,
      firstLease.httpReferrer
    )
    firstLease.consume()
    expect(
      resolveBrowserPageAttachReferrer(referrerToken, RENDERER_ID, TARGET_URL, false).httpReferrer
    ).toBeUndefined()

    const childGuest = createFakeContents(200, 'webview', RENDERER_ID)
    admitBrowserPageAttach(marker, RENDERER_ID, PARTITION)
    associateBrowserPageAttach(childGuest)
    startBrowserPageAttach(childGuest)
    expect(childGuest.loads).toEqual([{ url: TARGET_URL, options: { httpReferrer: REFERRER } }])

    // 2. Suppression boundaries through setWindowOpenHandler
    const suppressedCases: [string, Partial<Electron.HandlerDetails>, boolean][] = [
      [
        'preload rel="noopener noreferrer"',
        { frameName: 'listing_456', features: '', referrer: REFERRER },
        true
      ],
      [
        'window.open(..., "noreferrer")',
        { frameName: 'listing_789', features: 'noopener,noreferrer', referrer: REFERRER },
        false
      ],
      [
        'policy="no-referrer"',
        {
          frameName: 'listing_nr',
          features: 'noopener',
          referrer: { url: REFERRER.url, policy: 'no-referrer' }
        },
        false
      ],
      [
        'non-http(s) referrer URL',
        {
          frameName: 'listing_file_ref',
          features: 'noopener',
          referrer: { url: 'file:///tmp/secret.html', policy: 'default' }
        },
        false
      ]
    ]
    for (const [_label, details, preloadNoReferrer] of suppressedCases) {
      renderer.sent.length = 0
      opener.emit('before-mouse-event', {}, { type: 'mouseUp', button: 'left' })
      if (preloadNoReferrer) {
        opener.emit(
          'ipc-message',
          { senderFrame: opener.mainFrame },
          BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL,
          {
            kind: 'link',
            url: TARGET_URL,
            target: details.frameName ?? 'listing',
            suppressReferrer: true
          }
        )
      }
      opener.openWindow({ url: TARGET_URL, disposition: 'foreground-tab', ...details })
      expect(
        renderer.sent.find((e) => e.channel === 'browser:open-link-in-orca-tab')?.payload
      ).toEqual({ browserPageId: 'page-opener', url: TARGET_URL })
    }

    // 3. file: target URLs never receive an HTTP referrer token
    renderer.sent.length = 0
    const localOpener = createFakeContents(101, 'webview', RENDERER_ID, 'file:///tmp/index.html')
    manager.attachGuestPolicies(localOpener)
    manager.registerGuest({
      browserPageId: 'page-local',
      webContentsId: localOpener.id,
      rendererWebContentsId: renderer.id
    })
    manager.openNewTabPopup(
      localOpener,
      {
        url: 'file:///tmp/other.html',
        frameName: 'doc_1',
        disposition: 'foreground-tab',
        referrer: REFERRER
      },
      { byAgent: false, fromThisDesktop: true, systemBrowserChord: false },
      null
    )
    expect(readReferrerToken(renderer.sent)).toBeUndefined()
  })

  it('survives deferred cookie-restore retry (including Kagi private URLs) and drops referrer on explicit nav, different target, or history restore', () => {
    const kagiUrl = 'https://kagi.com/search?token=secret-token&q=cabin'
    const token = mintBrowserPageInitialReferrer(RENDERER_ID, kagiUrl, REFERRER)
    const firstLease = resolveBrowserPageAttachReferrer(token, RENDERER_ID, kagiUrl, false)
    const firstMarker = prepareBrowserPageAttach(
      'tab-retry',
      RENDERER_ID,
      PARTITION,
      kagiUrl,
      false,
      firstLease.httpReferrer
    )
    firstLease.release()
    deferBrowserPageAttach(firstMarker, Promise.resolve())

    // Retry after pendingRestore re-acquires the released lease and keeps httpReferrer
    const retryLease = resolveBrowserPageAttachReferrer(token, RENDERER_ID, kagiUrl, false)
    expect(retryLease.httpReferrer).toEqual(REFERRER)
    const retryMarker = prepareBrowserPageAttach(
      'tab-retry',
      RENDERER_ID,
      PARTITION,
      kagiUrl,
      false,
      retryLease.httpReferrer
    )
    retryLease.consume()

    const guest = createFakeContents(201, 'webview', RENDERER_ID)
    admitBrowserPageAttach(retryMarker, RENDERER_ID, PARTITION)
    associateBrowserPageAttach(guest)
    startBrowserPageAttach(guest)
    expect(guest.loads).toEqual([{ url: kagiUrl, options: { httpReferrer: REFERRER } }])

    // Superseded target URL passed to startBrowserPageAttach must not inherit the old referrer
    const diffMarker = prepareBrowserPageAttach(
      'tab-different',
      RENDERER_ID,
      PARTITION,
      TARGET_URL,
      false,
      REFERRER
    )
    const diffGuest = createFakeContents(202, 'webview', RENDERER_ID)
    admitBrowserPageAttach(diffMarker, RENDERER_ID, PARTITION)
    associateBrowserPageAttach(diffGuest)
    startBrowserPageAttach(diffGuest, 'https://other.example/navigated')
    expect(diffGuest.loads).toEqual([{ url: 'https://other.example/navigated' }])

    // Explicitly requested navigation consumes/drops the referrer
    const explicitToken = mintBrowserPageInitialReferrer(RENDERER_ID, TARGET_URL, REFERRER)
    expect(
      resolveBrowserPageAttachReferrer(explicitToken, RENDERER_ID, TARGET_URL, true).httpReferrer
    ).toBeUndefined()
    expect(
      resolveBrowserPageAttachReferrer(explicitToken, RENDERER_ID, TARGET_URL, false).httpReferrer
    ).toBeUndefined()

    // History restore (snapshot !== null) must restore history and never call loadURL with referrer
    const restoredMarker = prepareBrowserPageAttach(
      'tab-restored',
      RENDERER_ID,
      PARTITION,
      TARGET_URL,
      false,
      REFERRER
    )
    const page = pages.get('tab-restored')
    if (page) {
      page.history = { entries: [{ url: TARGET_URL, title: 'Saved' }], index: 0 }
    }
    const restoredGuest = createFakeContents(203, 'webview', RENDERER_ID)
    admitBrowserPageAttach(restoredMarker, RENDERER_ID, PARTITION)
    associateBrowserPageAttach(restoredGuest)
    startBrowserPageAttach(restoredGuest)
    expect(restoredGuest.restoreCalls).toHaveLength(1)
    expect(restoredGuest.loads).toEqual([])
  })

  it('forwards httpReferrer on offscreen serve tabs for noopener and suppresses it for noreferrer', () => {
    const opened: OffscreenBrowserTabOpenRequest[] = []
    manager.setOffscreenTabOpener((req) => opened.push(req))
    const offscreenGuest = createFakeContents(300, 'webview')
    manager.attachGuestPolicies(offscreenGuest)
    manager.registerOffscreenGuest({
      browserPageId: 'offscreen-1',
      worktreeId: 'wt-1',
      sessionProfileId: 'default',
      webContentsId: offscreenGuest.id
    })

    offscreenGuest.emit('before-mouse-event', {}, { type: 'mouseUp', button: 'left' })
    offscreenGuest.openWindow({
      url: TARGET_URL,
      frameName: 'listing_offscreen',
      disposition: 'foreground-tab',
      features: 'noopener',
      referrer: REFERRER
    })
    offscreenGuest.emit('before-mouse-event', {}, { type: 'mouseUp', button: 'left' })
    offscreenGuest.openWindow({
      url: TARGET_URL,
      frameName: 'listing_offscreen_nr',
      disposition: 'foreground-tab',
      features: 'noopener,noreferrer',
      referrer: REFERRER
    })

    expect(opened).toEqual([
      {
        worktreeId: 'wt-1',
        profileId: 'default',
        url: TARGET_URL,
        activate: true,
        pairedDeviceId: null,
        httpReferrer: REFERRER
      },
      {
        worktreeId: 'wt-1',
        profileId: 'default',
        url: TARGET_URL,
        activate: true,
        pairedDeviceId: null
      }
    ])
  })
})
