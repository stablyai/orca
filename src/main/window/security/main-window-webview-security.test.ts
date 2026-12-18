import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { app, powerMonitor, session, webFrameMain } from 'electron'
import { TOPO_BROWSER_PARTITION } from '../../../shared/browser/browser-session-partition'
import { DOC_PREVIEW_PARTITION } from '../../../shared/document-preview/doc-preview-scheme'
import {
  initializeBrowserProcessUserAgent,
  isBrowserProcessUserAgentInitialized
} from '../../browser/identity/browser-process-user-agent'
import { reverifyLocalBrowserWebRtcPolicies } from '../../browser/network/egress/local-browser-webrtc-policy'
import {
  mintDocPreviewGrant,
  revokeDocPreviewGrant
} from '../../browser/document-preview/doc-preview-grant-registry'
import { browserRouteSessionRegistry } from '../../browser/routing/sessions/browser-route-session-runtime'
import { PROXY_PROBE_URL } from '../../network/proxy-policy-resolution'
import { applyProxySettingsToSession } from '../../network/proxy-settings'
import { installMainWindowWebviewSecurity } from './main-window-webview-security'

type FakeSession = Electron.Session & {
  partition: string
  setProxyMock: ReturnType<typeof vi.fn>
  resolveProxyMock: ReturnType<typeof vi.fn>
}

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  const sessions = new Map<string, FakeSession>()
  const getSession = (partition: string): FakeSession => {
    let existing = sessions.get(partition)
    if (!existing) {
      const setProxyMock = vi.fn(async () => {})
      const resolveProxyMock = vi.fn(async () => 'DIRECT')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Electron Session test double covering proxy and extension surfaces touched by webview security.
      existing = {
        partition,
        extensions: { getExtension: () => null },
        setProxy: setProxyMock,
        resolveProxy: resolveProxyMock,
        closeAllConnections: vi.fn(async () => {}),
        setProxyMock,
        resolveProxyMock
      } as unknown as FakeSession
      sessions.set(partition, existing)
    }
    return existing
  }
  const mockApp = Object.assign(new Emitter(), {
    isPackaged: true,
    isReady: () => false,
    userAgentFallback:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Topo/1.0.0 Chrome/134.0.0.0 Electron/45.4.1 Safari/537.36',
    getPath: () => '/tmp/topo-test-userdata'
  })
  const ipcMain = new Emitter()
  const nativeTheme = new Emitter()
  const mockPowerMonitor = new Emitter()
  const mockFramesById = new Map<string, { frameTreeNodeId: number; origin?: string }>()
  return {
    app: mockApp,
    ipcMain,
    nativeTheme,
    powerMonitor: mockPowerMonitor,
    session: {
      defaultSession: getSession(''),
      fromPartition: getSession
    },
    webContents: {
      fromId: () => undefined,
      getAllWebContents: () => []
    },
    webFrameMain: {
      fromId: vi.fn((processId: number, routingId: number) =>
        mockFramesById.get(`${processId}:${routingId}`)
      ),
      __framesById: mockFramesById
    }
  }
})

vi.mock('../../browser/hub/browser-hub-loader', () => import('./browser-hub-loader.test-support'))

type WebRtcPolicy = 'default' | 'default_public_interface_only' | 'disable_non_proxied_udp'

let nextWebContentsId = 100

class FakeWebContents extends EventEmitter {
  readonly id = nextWebContentsId++
  readonly session: Electron.Session
  readonly debugger = Object.assign(new EventEmitter(), { isAttached: () => false })
  readonly navigationHistory = { canGoBack: () => false, canGoForward: () => false }
  readonly mainFrame: {
    frameTreeNodeId: number
    url: string
    origin?: string
    name: string
    isDestroyed: () => boolean
    framesInSubtree?: {
      frameTreeNodeId: number
      url: string
      origin?: string
      isDestroyed: () => boolean
    }[]
  } = {
    frameTreeNodeId: 1,
    url: 'about:blank',
    name: '',
    isDestroyed: () => false
  }
  private destroyed = false
  private loading = false
  private policy: WebRtcPolicy
  private currentUrl: string
  hostWebContents: Electron.WebContents | null = null

  constructor(
    guestSession: Electron.Session,
    options: { initialPolicy?: WebRtcPolicy; url?: string } = {}
  ) {
    super()
    this.session = guestSession
    this.policy = options.initialPolicy ?? 'default'
    this.currentUrl = options.url ?? 'about:blank'
    this.mainFrame.url = this.currentUrl
  }

  getType = (): string => (this.hostWebContents ? 'webview' : 'window')
  isDestroyed = (): boolean => this.destroyed
  isCrashed = (): boolean => false
  isLoading = (): boolean => this.loading
  setLoading = (loading: boolean): void => {
    this.loading = loading
  }
  getURL = (): string => this.currentUrl
  setCurrentUrl = (url: string): void => {
    this.currentUrl = url
    this.mainFrame.url = url
  }
  getTitle = (): string => ''
  isLoadingMainFrame = (): boolean => false
  setWindowOpenHandler = (): void => {}
  send = (): void => {}
  close = (): void => {
    if (this.destroyed) {
      return
    }
    this.destroyed = true
    this.emit('destroyed')
  }
  setWebRTCIPHandlingPolicy = (policy: WebRtcPolicy): void => {
    this.policy = policy
  }
  getWebRTCIPHandlingPolicy = (): WebRtcPolicy => this.policy
}

type MockFramesById = Map<string, { frameTreeNodeId: number; origin?: string }>

function getMockFramesById(): MockFramesById {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: electron mock above attaches __framesById to webFrameMain for frame-swap lookup tests.
  const mockFrames = webFrameMain as unknown as { __framesById: MockFramesById }
  return mockFrames.__framesById
}

function getFakeSession(partition: string): FakeSession {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session.fromPartition always returns FakeSession from the electron mock above.
  return session.fromPartition(partition) as unknown as FakeSession
}

function createWindowWithWebviewSecurity() {
  const webContents = new FakeWebContents(session.defaultSession)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installMainWindowWebviewSecurity only accesses mainWindow.webContents.
  const mainWindow = { webContents } as unknown as Electron.BrowserWindow
  installMainWindowWebviewSecurity(mainWindow)
  return {
    mainWebContents: webContents,
    attachGuest(partition: string, url = 'about:blank') {
      // Mirrors Chromium's BrowserPluginGuest::InitInternal copying the embedder's RendererPreferences.
      const guest = new FakeWebContents(session.fromPartition(partition), {
        initialPolicy: webContents.getWebRTCIPHandlingPolicy(),
        url
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: guest models the WebContents surface touched by did-attach-webview.
      guest.hostWebContents = webContents as unknown as Electron.WebContents
      webContents.emit('did-attach-webview', {}, guest)
      return guest
    },
    createPopupWindow(partition: string, url = 'about:blank') {
      // Mirrors Chromium creating a child BrowserWindow with default WebRTC policy.
      const popup = new FakeWebContents(session.fromPartition(partition), {
        initialPolicy: 'default',
        url
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: web-contents-created listener ignores the Electron.Event parameter.
      const event = {} as Electron.Event
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: web-contents-created listener only accesses the WebContents surface modeled by FakeWebContents.
      const popupContents = popup as unknown as Electron.WebContents
      app.emit('web-contents-created', event, popupContents)
      return popup
    },
    dispose() {
      webContents.close()
    }
  }
}

describe('main window webview WebRTC IP handling policy boundary', () => {
  const cleanups: (() => void)[] = []

  beforeAll(() => {
    if (!isBrowserProcessUserAgentInitialized()) {
      initializeBrowserProcessUserAgent('clean')
    }
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    for (const cleanup of cleanups.splice(0)) {
      cleanup()
    }
    const localSession = getFakeSession(TOPO_BROWSER_PARTITION)
    localSession.setProxyMock.mockReset().mockResolvedValue(undefined)
    localSession.resolveProxyMock.mockReset().mockResolvedValue('DIRECT')
    await applyProxySettingsToSession(localSession, {}, { env: {} }).catch(() => {})
  })

  it('keeps local browser profile guests fail-closed before proxy resolution settles as direct', async () => {
    const localSession = getFakeSession(TOPO_BROWSER_PARTITION)
    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    // Before proxy resolution has settled on the session, stay fail-closed.
    const unverifiedGuest = host.attachGuest(TOPO_BROWSER_PARTITION, 'https://example.com')
    const unverifiedPopup = host.createPopupWindow(TOPO_BROWSER_PARTITION, 'https://example.com')
    cleanups.push(
      () => unverifiedGuest.close(),
      () => unverifiedPopup.close()
    )
    expect(unverifiedGuest.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(unverifiedPopup.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // Once proxy resolution settles as direct, active guests verify their own URLs before loosening.
    await applyProxySettingsToSession(localSession, {}, { env: {} })
    await vi.waitFor(() => {
      expect(unverifiedGuest.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(unverifiedPopup.getWebRTCIPHandlingPolicy()).toBe('default')
    })

    const localGuest = host.attachGuest(TOPO_BROWSER_PARTITION, 'https://example.com')
    cleanups.push(() => localGuest.close())

    expect(host.mainWebContents.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    // While the attach check runs, only the newly attaching guest is fenced; verified siblings stay default.
    expect(unverifiedGuest.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(unverifiedPopup.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(localGuest.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    await vi.waitFor(() => {
      expect(unverifiedGuest.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(unverifiedPopup.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(localGuest.getWebRTCIPHandlingPolicy()).toBe('default')
    })
  })

  it('keeps local profile tabs and popups fenced when app, env, system, or failed proxy is active', async () => {
    const localSession = getFakeSession(TOPO_BROWSER_PARTITION)
    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    // 1. Explicit app HTTP proxy
    await applyProxySettingsToSession(
      localSession,
      { httpProxyUrl: 'http://proxy.example:8080' },
      { env: {} }
    )
    const settingsGuest = host.attachGuest(TOPO_BROWSER_PARTITION, 'https://example.com')
    const settingsPopup = host.createPopupWindow(TOPO_BROWSER_PARTITION, 'https://example.com')
    cleanups.push(
      () => settingsGuest.close(),
      () => settingsPopup.close()
    )
    expect(settingsGuest.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(settingsPopup.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // 2. Environment proxy
    await applyProxySettingsToSession(
      localSession,
      {},
      { env: { HTTPS_PROXY: 'http://env-proxy.example:3128' } }
    )
    const envGuest = host.attachGuest(TOPO_BROWSER_PARTITION, 'https://example.com')
    cleanups.push(() => envGuest.close())
    expect(envGuest.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // 3. System proxy
    localSession.resolveProxyMock.mockResolvedValue('PROXY sys-proxy.example:8080')
    await applyProxySettingsToSession(localSession, {}, { env: {} })
    const systemGuest = host.attachGuest(TOPO_BROWSER_PARTITION, 'https://example.com')
    cleanups.push(() => systemGuest.close())
    expect(systemGuest.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // 4. Failed proxy application remains fail-closed
    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    localSession.setProxyMock.mockRejectedValue(new Error('setProxy failed'))
    await expect(
      applyProxySettingsToSession(
        localSession,
        { httpProxyUrl: 'http://broken-proxy.example:8080' },
        { env: {} }
      )
    ).rejects.toThrow('setProxy failed')
    localSession.setProxyMock.mockResolvedValue(undefined)
    const failedGuest = host.attachGuest(TOPO_BROWSER_PARTITION, 'https://example.com')
    cleanups.push(() => failedGuest.close())
    expect(failedGuest.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
  })

  it('re-fences open local profile tabs and popups on live proxy transitions and post-startup system proxy changes', async () => {
    const localSession = getFakeSession(TOPO_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    const tab = host.attachGuest(TOPO_BROWSER_PARTITION, 'https://example.com')
    const popup = host.createPopupWindow(TOPO_BROWSER_PARTITION, 'https://example.com')
    cleanups.push(
      () => tab.close(),
      () => popup.close()
    )
    await vi.waitFor(() => {
      expect(tab.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(popup.getWebRTCIPHandlingPolicy()).toBe('default')
    })

    // Live transition into explicit proxy fences synchronously before setProxy settles.
    let resolveSetProxy: (() => void) | undefined
    cleanups.push(() => resolveSetProxy?.())
    localSession.setProxyMock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSetProxy = resolve
        })
    )
    const enablingProxy = applyProxySettingsToSession(
      localSession,
      { httpProxyUrl: 'http://live-proxy.example:8080' },
      { env: {} }
    )
    expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(popup.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    await vi.waitFor(() => expect(resolveSetProxy).toBeTypeOf('function'))
    resolveSetProxy!()
    await enablingProxy
    expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(popup.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // Clearing settings proxy while an env proxy is active stays fenced.
    await applyProxySettingsToSession(
      localSession,
      {},
      { env: { ALL_PROXY: 'socks5://env-socks.example:1080' } }
    )
    expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(popup.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // Clearing proxy back to direct restores default only after settlement.
    let resolveClearProxy: (() => void) | undefined
    cleanups.push(() => resolveClearProxy?.())
    localSession.setProxyMock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveClearProxy = resolve
        })
    )
    const clearingProxy = applyProxySettingsToSession(localSession, {}, { env: {} })
    expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(popup.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    await vi.waitFor(() => expect(resolveClearProxy).toBeTypeOf('function'))
    resolveClearProxy!()
    await clearingProxy
    await vi.waitFor(() => {
      expect(tab.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(popup.getWebRTCIPHandlingPolicy()).toBe('default')
    })

    // An OS system proxy enabled after startup fences every guest on the next page load.
    localSession.resolveProxyMock.mockResolvedValue('PROXY post-startup.example:8080')
    tab.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    await vi.waitFor(() => {
      expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
      expect(popup.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    })

    // Turning it off again restores default on the next attach.
    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    const laterTab = host.attachGuest(TOPO_BROWSER_PARTITION, 'https://example.com')
    cleanups.push(() => laterTab.close())
    expect(laterTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    await vi.waitFor(() => {
      expect(tab.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(popup.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(laterTab.getWebRTCIPHandlingPolicy()).toBe('default')
    })
  })

  it('keeps disable_non_proxied_udp for route, doc preview, and unrecognized non-profile guests', async () => {
    const localSession = getFakeSession(TOPO_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const routePartition = `persist:topo-browser-v1-${'a'.repeat(64)}`
    const routeSession = session.fromPartition(routePartition)
    vi.spyOn(browserRouteSessionRegistry, 'getPartitionForSession').mockImplementation(
      (candidate) => (candidate === routeSession ? routePartition : null)
    )

    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    const routeGuest = host.attachGuest(routePartition, 'about:blank')
    const docPreviewGuest = host.attachGuest(
      DOC_PREVIEW_PARTITION,
      'topo-preview://grant/index.html'
    )
    const unknownGuest = host.attachGuest('persist:unrecognized-partition', 'https://example.com')
    cleanups.push(
      () => routeGuest.close(),
      () => docPreviewGuest.close(),
      () => unknownGuest.close()
    )

    expect(routeGuest.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(docPreviewGuest.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(unknownGuest.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
  })

  it('enforces per-origin proxy resolution under selective OS PAC, redirects, subframes, and non-http(s) URLs', async () => {
    const localSession = getFakeSession(TOPO_BROWSER_PARTITION)
    // Selective PAC: baseline probe URL and direct.example.com are DIRECT, meet.example.com is proxied.
    localSession.resolveProxyMock.mockImplementation(async (url: string) => {
      if (url === PROXY_PROBE_URL || url.startsWith('https://direct.example.com/')) {
        return 'DIRECT'
      }
      if (
        url.startsWith('https://meet.example.com/') ||
        url.startsWith('https://proxied-frame.example.com/')
      ) {
        return 'PROXY corp-pac.example:8080'
      }
      return 'PROXY fallback-pac.example:8080'
    })
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    const proxiedTab = host.attachGuest(TOPO_BROWSER_PARTITION, 'https://meet.example.com/room/1')
    const directTab = host.attachGuest(TOPO_BROWSER_PARTITION, 'https://direct.example.com/call')
    const blankTab = host.attachGuest(TOPO_BROWSER_PARTITION, 'about:blank')
    const fileTab = host.attachGuest(TOPO_BROWSER_PARTITION, 'file:///tmp/local.html')
    cleanups.push(
      () => proxiedTab.close(),
      () => directTab.close(),
      () => blankTab.close(),
      () => fileTab.close()
    )

    await vi.waitFor(() => {
      expect(directTab.getWebRTCIPHandlingPolicy()).toBe('default')
    })
    expect(proxiedTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(blankTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(fileTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // Navigating a proxied tab toward a direct URL stays fenced until commit so the old proxied document cannot leak.
    proxiedTab.emit('did-start-navigation', {
      isMainFrame: true,
      isSameDocument: false,
      url: 'https://direct.example.com/after-proxied'
    })
    await vi.waitFor(() => expect(directTab.getWebRTCIPHandlingPolicy()).toBe('default'))
    expect(proxiedTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // Once committed to the direct URL, the tab unlocks default.
    proxiedTab.setCurrentUrl('https://direct.example.com/after-proxied')
    proxiedTab.emit('did-navigate', {}, 'https://direct.example.com/after-proxied')
    await vi.waitFor(() => {
      expect(proxiedTab.getWebRTCIPHandlingPolicy()).toBe('default')
    })

    // A redirect from a direct URL to a proxied URL re-fences the tab immediately.
    directTab.emit('did-redirect-navigation', {
      isMainFrame: true,
      isSameDocument: false,
      url: 'https://meet.example.com/redirected'
    })
    expect(directTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    await vi.waitFor(() => expect(proxiedTab.getWebRTCIPHandlingPolicy()).toBe('default'))
    expect(directTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // A proxied subframe inside a direct main frame keeps the guest fenced, and clearing it
    // after an out-of-process frame swap (new processId/routingId, same frameTreeNodeId) restores default.
    localSession.resolveProxyMock.mockClear()
    proxiedTab.emit('did-start-navigation', {
      isMainFrame: false,
      isSameDocument: false,
      url: 'https://proxied-frame.example.com/embed?token=secret',
      frame: { frameTreeNodeId: 7, processId: 1, routingId: 42 }
    })
    expect(proxiedTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    await vi.waitFor(() => {
      // HTTPS URLs are normalized to origin before PAC evaluation (matching Chromium).
      expect(localSession.resolveProxyMock).toHaveBeenCalledWith(
        'https://proxied-frame.example.com/'
      )
    })
    await Promise.resolve()
    expect(proxiedTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // Simulate OOPIF swap: committed frame gets new processId/routingId but keeps frameTreeNodeId 7.
    const framesById = getMockFramesById()
    framesById.set('2:99', { frameTreeNodeId: 7 })
    cleanups.push(() => framesById.delete('2:99'))
    proxiedTab.emit(
      'did-frame-navigate',
      {},
      'https://direct.example.com/embed',
      200,
      'OK',
      false,
      2,
      99
    )
    await vi.waitFor(() => {
      expect(proxiedTab.getWebRTCIPHandlingPolicy()).toBe('default')
    })
  })

  it('keeps sibling tabs unfenced during guest-scoped navigation unless the OS proxy turns on', async () => {
    const localSession = getFakeSession(TOPO_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    const callTab = host.attachGuest(TOPO_BROWSER_PARTITION, 'https://direct.example.com/call')
    const browseTab = host.attachGuest(TOPO_BROWSER_PARTITION, 'https://direct.example.com/browse')
    cleanups.push(
      () => callTab.close(),
      () => browseTab.close()
    )
    await vi.waitFor(() => {
      expect(callTab.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(browseTab.getWebRTCIPHandlingPolicy()).toBe('default')
    })

    // Hold browseTab's navigation probe in flight: only browseTab is fenced, callTab stays default.
    const pendingResolvers: ((value: string) => void)[] = []
    localSession.resolveProxyMock.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          pendingResolvers.push(resolve)
        })
    )
    browseTab.emit('did-start-navigation', {
      isMainFrame: true,
      isSameDocument: false,
      url: 'http://direct.example.com/path?query=1'
    })
    expect(browseTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(callTab.getWebRTCIPHandlingPolicy()).toBe('default')

    // If the baseline check inside browseTab's navigation detects a live OS proxy, BOTH tabs are fenced.
    const baselineResolve = pendingResolvers.shift()
    expect(baselineResolve).toBeTypeOf('function')
    baselineResolve!('PROXY live-detected.example:8080')
    await vi.waitFor(() => {
      expect(callTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
      expect(browseTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    })
  })

  it('re-fences already-open local browser guests when an OS proxy turns on mid-session across focus, wake, unlock, and online signals', async () => {
    const localSession = getFakeSession(TOPO_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    const tab = host.attachGuest(TOPO_BROWSER_PARTITION, 'https://direct.example.com/meeting')
    const popup = host.createPopupWindow(TOPO_BROWSER_PARTITION, 'https://direct.example.com/pop')
    cleanups.push(
      () => tab.close(),
      () => popup.close()
    )
    await vi.waitFor(() => {
      expect(tab.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(popup.getWebRTCIPHandlingPolicy()).toBe('default')
    })

    // 1. OS proxy turns on while user is in another app, then returns to Topo window (browser-window-focus).
    localSession.resolveProxyMock.mockClear()
    localSession.resolveProxyMock.mockResolvedValue('PROXY os-proxy.example:8080')
    app.emit('browser-window-focus')
    expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(popup.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    await vi.waitFor(() => {
      expect(localSession.resolveProxyMock).toHaveBeenCalledWith(PROXY_PROBE_URL)
    })
    await Promise.resolve()
    expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(popup.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // OS proxy turns back off; powerMonitor resume restores default.
    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    powerMonitor.emit('resume')
    await vi.waitFor(() => {
      expect(tab.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(popup.getWebRTCIPHandlingPolicy()).toBe('default')
    })

    // 2. OS proxy turns on while locked; unlock-screen re-fences all open guests.
    localSession.resolveProxyMock.mockResolvedValue('PROXY corp-vpn.example:3128')
    powerMonitor.emit('unlock-screen')
    expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(popup.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // 3. Direct again via online network-return reverify, then OS proxy turns on and online re-fences.
    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    reverifyLocalBrowserWebRtcPolicies()
    await vi.waitFor(() => {
      expect(tab.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(popup.getWebRTCIPHandlingPolicy()).toBe('default')
    })

    localSession.resolveProxyMock.mockResolvedValue('PROXY online-shift.example:8080')
    reverifyLocalBrowserWebRtcPolicies()
    expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(popup.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
  })

  it('fences all tracked guests while a recheck is in flight and discards stale probe answers', async () => {
    const localSession = getFakeSession(TOPO_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    const openTab = host.attachGuest(TOPO_BROWSER_PARTITION, 'https://direct.example.com/open')
    cleanups.push(() => openTab.close())
    await vi.waitFor(() => expect(openTab.getWebRTCIPHandlingPolicy()).toBe('default'))

    // Hold the probe in flight when a second tab attaches.
    const pendingResolvers: ((value: string) => void)[] = []
    localSession.resolveProxyMock.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          pendingResolvers.push(resolve)
        })
    )

    const secondTab = host.attachGuest(TOPO_BROWSER_PARTITION, 'https://direct.example.com/second')
    cleanups.push(() => secondTab.close())

    // Attaching a new tab fences only the new tab while its probe is in flight; already-direct siblings stay default.
    expect(openTab.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(secondTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // Before the first probe finishes, switch the OS proxy on and trigger a superseding session recheck.
    const firstProbeResolve = pendingResolvers.shift()
    expect(firstProbeResolve).toBeTypeOf('function')
    localSession.resolveProxyMock.mockClear()
    localSession.resolveProxyMock.mockResolvedValue('PROXY late-os-proxy.example:8080')
    app.emit('browser-window-focus')

    // The session-wide focus recheck fences BOTH tracked guests synchronously.
    expect(openTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(secondTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // Resolving the stale first probe with 'DIRECT' must NOT loosen either guest.
    firstProbeResolve!('DIRECT')
    await vi.waitFor(() => {
      expect(localSession.resolveProxyMock).toHaveBeenCalledWith(PROXY_PROBE_URL)
    })
    await Promise.resolve()
    expect(openTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(secondTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
  })

  it('re-probes HTTP same-document path changes while skipping unchanged HTTPS/fragment pushState', async () => {
    const localSession = getFakeSession(TOPO_BROWSER_PARTITION)
    localSession.resolveProxyMock.mockImplementation(async (url: string) => {
      if (url === 'http://app.local/proxied?x=1') {
        return 'PROXY path-pac.example:8080'
      }
      return 'DIRECT'
    })
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    const httpTab = host.attachGuest(TOPO_BROWSER_PARTITION, 'http://app.local/direct')
    const httpsTab = host.attachGuest(TOPO_BROWSER_PARTITION, 'https://direct.example.com/a')
    cleanups.push(
      () => httpTab.close(),
      () => httpsTab.close()
    )
    await vi.waitFor(() => {
      expect(httpTab.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(httpsTab.getWebRTCIPHandlingPolicy()).toBe('default')
    })

    // HTTPS same-origin pushState and HTTP fragment-only change do not trigger re-probing.
    localSession.resolveProxyMock.mockClear()
    httpsTab.setCurrentUrl('https://direct.example.com/b?q=1')
    httpsTab.emit('did-navigate-in-page', {}, 'https://direct.example.com/b?q=1', true, 1, 1)
    httpTab.setCurrentUrl('http://app.local/direct#section')
    httpTab.emit('did-navigate-in-page', {}, 'http://app.local/direct#section', true, 1, 1)
    expect(localSession.resolveProxyMock).not.toHaveBeenCalled()
    expect(httpTab.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(httpsTab.getWebRTCIPHandlingPolicy()).toBe('default')

    // HTTP same-document path/query change triggers re-probe and fences the proxied path.
    httpTab.setCurrentUrl('http://app.local/proxied?x=1')
    httpTab.emit('did-navigate-in-page', {}, 'http://app.local/proxied?x=1', true, 1, 1)
    expect(httpTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    await vi.waitFor(() => {
      expect(localSession.resolveProxyMock).toHaveBeenCalledWith('http://app.local/proxied?x=1')
    })
    await Promise.resolve()
    expect(httpTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // Repeated fragment/replaceState on an already-fenced URL does not re-probe continuously.
    localSession.resolveProxyMock.mockClear()
    httpTab.setCurrentUrl('http://app.local/proxied?x=1#scroll')
    httpTab.emit('did-navigate-in-page', {}, 'http://app.local/proxied?x=1#scroll', true, 1, 1)
    expect(localSession.resolveProxyMock).not.toHaveBeenCalled()
  })

  it('fences data: and opaque about:blank child frames while preserving same-origin about:blank iframes', async () => {
    const localSession = getFakeSession(TOPO_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    const tab = host.attachGuest(TOPO_BROWSER_PARTITION, 'https://direct.example.com/call')
    cleanups.push(() => tab.close())

    // Same-origin about:blank (including fragment/query) inherits verified https origin.
    tab.mainFrame.framesInSubtree = [
      tab.mainFrame,
      {
        frameTreeNodeId: 10,
        url: 'about:blank#helper',
        origin: 'https://direct.example.com',
        isDestroyed: () => false
      }
    ]
    await vi.waitFor(() => expect(tab.getWebRTCIPHandlingPolicy()).toBe('default'))

    // Sandboxed opaque about:blank child frame must fail closed.
    tab.mainFrame.framesInSubtree = [
      tab.mainFrame,
      {
        frameTreeNodeId: 11,
        url: 'about:blank',
        origin: 'null',
        isDestroyed: () => false
      }
    ]
    reverifyLocalBrowserWebRtcPolicies()
    await vi.waitFor(() => expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp'))

    // Restoring to clean main frame recovers default; starting a data: subframe fences immediately.
    tab.mainFrame.framesInSubtree = [tab.mainFrame]
    reverifyLocalBrowserWebRtcPolicies()
    await vi.waitFor(() => expect(tab.getWebRTCIPHandlingPolicy()).toBe('default'))

    tab.emit('did-start-navigation', {
      isMainFrame: false,
      isSameDocument: false,
      url: 'data:text/html,<script>new RTCPeerConnection()</script>',
      frame: { frameTreeNodeId: 12, origin: 'null', processId: 1, routingId: 50 }
    })
    expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
  })

  it('holds subframe overflow fence until did-stop-loading and reconciles non-committing navigations', async () => {
    const localSession = getFakeSession(TOPO_BROWSER_PARTITION)
    localSession.resolveProxyMock.mockImplementation(async (url: string) =>
      url.startsWith('https://proxied.example.com/') ? 'PROXY corp.example:8080' : 'DIRECT'
    )
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    const tab = host.attachGuest(TOPO_BROWSER_PARTITION, 'https://direct.example.com/app')
    cleanups.push(() => tab.close())
    await vi.waitFor(() => expect(tab.getWebRTCIPHandlingPolicy()).toBe('default'))

    // 1. Trigger >32 distinct pending subframes; clearing the first 32 while the 33rd is still loading stays fenced.
    const framesById = getMockFramesById()
    tab.setLoading(true)
    for (let i = 1; i <= 33; i++) {
      tab.emit('did-start-navigation', {
        isMainFrame: false,
        isSameDocument: false,
        url: `https://sub-${i}.example.com/`,
        frame: { frameTreeNodeId: 100 + i, processId: 1, routingId: 100 + i }
      })
    }
    expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    for (let i = 1; i <= 32; i++) {
      framesById.set(`1:${100 + i}`, { frameTreeNodeId: 100 + i })
      cleanups.push(() => framesById.delete(`1:${100 + i}`))
      tab.emit(
        'did-frame-navigate',
        {},
        `https://sub-${i}.example.com/`,
        200,
        'OK',
        false,
        1,
        100 + i
      )
    }
    // 33rd untracked subframe is still loading; must remain fenced even though tracked map drained.
    tab.emit('did-stop-loading')
    expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // Once all loads finish, did-stop-loading clears overflow and re-verifies the live frame tree.
    tab.setLoading(false)
    tab.emit('did-stop-loading')
    await vi.waitFor(() => expect(tab.getWebRTCIPHandlingPolicy()).toBe('default'))

    // 2. Non-committing navigation (e.g. HTTP 204 / download) to a proxied URL fences, then recovers on did-stop-loading.
    tab.setLoading(true)
    tab.emit('did-start-navigation', {
      isMainFrame: true,
      isSameDocument: false,
      url: 'https://proxied.example.com/download'
    })
    expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    tab.setLoading(false)
    tab.emit('did-stop-loading')
    await vi.waitFor(() => expect(tab.getWebRTCIPHandlingPolicy()).toBe('default'))
  })

  it('keeps about:blank popups fenced until commit and recovers when a proxied child iframe commits a direct URL', async () => {
    const localSession = getFakeSession(TOPO_BROWSER_PARTITION)
    localSession.resolveProxyMock.mockImplementation(async (url: string) =>
      url.startsWith('https://proxied-frame.example.com/') ? 'PROXY corp.example:8080' : 'DIRECT'
    )
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    // 1. An about:blank popup starting a direct navigation stays fenced until did-navigate commits.
    const blankPopup = host.createPopupWindow(TOPO_BROWSER_PARTITION, 'about:blank')
    cleanups.push(() => blankPopup.close())
    expect(blankPopup.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    blankPopup.emit('did-start-navigation', {
      isMainFrame: true,
      isSameDocument: false,
      url: 'https://direct.example.com/popup'
    })
    await Promise.resolve()
    expect(blankPopup.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    blankPopup.setCurrentUrl('https://direct.example.com/popup')
    blankPopup.emit('did-navigate', {}, 'https://direct.example.com/popup')
    await vi.waitFor(() => expect(blankPopup.getWebRTCIPHandlingPolicy()).toBe('default'))

    // 2. Replacing a committed proxied child frame with a direct URL stays fenced until commit, then recovers.
    const tab = host.attachGuest(TOPO_BROWSER_PARTITION, 'https://direct.example.com/host')
    cleanups.push(() => tab.close())
    tab.mainFrame.framesInSubtree = [
      tab.mainFrame,
      {
        frameTreeNodeId: 20,
        url: 'https://proxied-frame.example.com/ad',
        origin: 'https://proxied-frame.example.com',
        isDestroyed: () => false
      }
    ]
    reverifyLocalBrowserWebRtcPolicies()
    await vi.waitFor(() => expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp'))

    tab.emit('did-start-navigation', {
      isMainFrame: false,
      isSameDocument: false,
      url: 'https://direct.example.com/widget',
      frame: { frameTreeNodeId: 20, processId: 1, routingId: 20 }
    })
    await Promise.resolve()
    expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // Once the direct child commits (replacing the proxied URL in framesInSubtree), the guest recovers.
    const framesById = getMockFramesById()
    framesById.set('2:20', { frameTreeNodeId: 20, origin: 'https://direct.example.com' })
    cleanups.push(() => framesById.delete('2:20'))
    tab.mainFrame.framesInSubtree = [
      tab.mainFrame,
      {
        frameTreeNodeId: 20,
        url: 'https://direct.example.com/widget',
        origin: 'https://direct.example.com',
        isDestroyed: () => false
      }
    ]
    tab.emit('did-frame-navigate', {}, 'https://direct.example.com/widget', 200, 'OK', false, 2, 20)
    await vi.waitFor(() => expect(tab.getWebRTCIPHandlingPolicy()).toBe('default'))
  })
})

describe('main window webview guest renderer arguments', () => {
  it('disables DNS prefetching for document preview guests', () => {
    // Why first: installing the window policy revokes every earlier preview grant.
    const host = createWindowWithWebviewSecurity()
    const grant = mintDocPreviewGrant({
      owner: {
        kind: 'runtime',
        environmentId: 'environment-1',
        worktreeSelector: 'id:worktree-1',
        worktreeRoot: '/repo'
      },
      requestBase: '/repo',
      root: '/repo/docs',
      entryRelativePath: 'docs/index.html',
      browserPageId: 'page-1'
    })
    const event = { preventDefault: vi.fn() }
    const webPreferences: Electron.WebPreferences = {
      partition: DOC_PREVIEW_PARTITION,
      additionalArguments: ['--inherited-from-host']
    }
    host.mainWebContents.emit('will-attach-webview', event, webPreferences, {
      src: `topo-preview://${grant.id}/docs/index.html`
    })
    revokeDocPreviewGrant(grant.id)
    host.dispose()

    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(webPreferences.additionalArguments).toEqual([
      '--blink-settings=dnsPrefetchingEnabled=false'
    ])
  })
})
