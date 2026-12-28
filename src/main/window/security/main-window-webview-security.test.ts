import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { app, session, webFrameMain } from 'electron'
import { ORCA_BROWSER_PARTITION } from '#shared/browser/browser-session-partition'
import { DOC_PREVIEW_PARTITION } from '#shared/document-preview/doc-preview-scheme'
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
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Orca/1.0.0 Chrome/134.0.0.0 Electron/45.4.1 Safari/537.36',
    getPath: () => '/tmp/orca-test-userdata'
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
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    localSession.setProxyMock.mockReset().mockResolvedValue(undefined)
    localSession.resolveProxyMock.mockReset().mockResolvedValue('DIRECT')
    await applyProxySettingsToSession(localSession, {}, { env: {} }).catch(() => {})
  })

  it('keeps local browser profile guests fail-closed before proxy resolution settles as direct', async () => {
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    // Before proxy resolution has settled on the session, stay fail-closed.
    const unverifiedGuest = host.attachGuest(ORCA_BROWSER_PARTITION, 'https://example.com')
    const unverifiedPopup = host.createPopupWindow(ORCA_BROWSER_PARTITION, 'https://example.com')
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

    const localGuest = host.attachGuest(ORCA_BROWSER_PARTITION, 'https://example.com')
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
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    // 1. Explicit app HTTP proxy
    await applyProxySettingsToSession(
      localSession,
      { httpProxyUrl: 'http://proxy.example:8080' },
      { env: {} }
    )
    const settingsGuest = host.attachGuest(ORCA_BROWSER_PARTITION, 'https://example.com')
    const settingsPopup = host.createPopupWindow(ORCA_BROWSER_PARTITION, 'https://example.com')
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
    const envGuest = host.attachGuest(ORCA_BROWSER_PARTITION, 'https://example.com')
    cleanups.push(() => envGuest.close())
    expect(envGuest.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')

    // 3. System proxy
    localSession.resolveProxyMock.mockResolvedValue('PROXY sys-proxy.example:8080')
    await applyProxySettingsToSession(localSession, {}, { env: {} })
    const systemGuest = host.attachGuest(ORCA_BROWSER_PARTITION, 'https://example.com')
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
    const failedGuest = host.attachGuest(ORCA_BROWSER_PARTITION, 'https://example.com')
    cleanups.push(() => failedGuest.close())
    expect(failedGuest.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
  })

  it('keeps disable_non_proxied_udp for route, doc preview, and unrecognized non-profile guests', async () => {
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const routePartition = `persist:orca-browser-v1-${'a'.repeat(64)}`
    const routeSession = session.fromPartition(routePartition)
    vi.spyOn(browserRouteSessionRegistry, 'getPartitionForSession').mockImplementation(
      (candidate) => (candidate === routeSession ? routePartition : null)
    )

    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    const routeGuest = host.attachGuest(routePartition, 'about:blank')
    const docPreviewGuest = host.attachGuest(
      DOC_PREVIEW_PARTITION,
      'orca-preview://grant/index.html'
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
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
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

    const proxiedTab = host.attachGuest(ORCA_BROWSER_PARTITION, 'https://meet.example.com/room/1')
    const directTab = host.attachGuest(ORCA_BROWSER_PARTITION, 'https://direct.example.com/call')
    const blankTab = host.attachGuest(ORCA_BROWSER_PARTITION, 'about:blank')
    const fileTab = host.attachGuest(ORCA_BROWSER_PARTITION, 'file:///tmp/local.html')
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

  it('fences all tracked guests while a recheck is in flight and discards stale probe answers', async () => {
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    const openTab = host.attachGuest(ORCA_BROWSER_PARTITION, 'https://direct.example.com/open')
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

    const secondTab = host.attachGuest(ORCA_BROWSER_PARTITION, 'https://direct.example.com/second')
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

  it('fences data: and opaque about:blank child frames while preserving same-origin about:blank iframes', async () => {
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    const tab = host.attachGuest(ORCA_BROWSER_PARTITION, 'https://direct.example.com/call')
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
      src: `orca-preview://${grant.id}/docs/index.html`
    })
    revokeDocPreviewGrant(grant.id)
    host.dispose()

    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(webPreferences.additionalArguments).toEqual([
      '--blink-settings=dnsPrefetchingEnabled=false'
    ])
  })
})

describe('main window webview console message forwarding', () => {
  // Issue 75736: Electron's built-in <webview> guest-view-manager forwards guest console-message
  // payloads to the host window over IPC without a limit, aborting the main process on Windows.
  it('caps oversized console messages forwarded by pre-attached webview listeners', () => {
    const host = createWindowWithWebviewSecurity()
    const guest = new FakeWebContents(session.fromPartition(ORCA_BROWSER_PARTITION), {
      url: 'https://example.com'
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: guest models the WebContents surface touched by did-attach-webview.
    guest.hostWebContents = host.mainWebContents as unknown as Electron.WebContents

    // Mirrors Electron's guest-view-manager attaching its console forwarder before did-attach-webview.
    const forwarded: {
      detailsMessage: string
      detailsSourceId: string
      level?: number
      message?: string
      line?: number
      sourceId?: string
    }[] = []
    guest.on(
      'console-message',
      (
        details: { message: string; sourceId: string },
        level?: number,
        message?: string,
        line?: number,
        sourceId?: string
      ) => {
        forwarded.push({
          detailsMessage: details.message,
          detailsSourceId: details.sourceId,
          level,
          message,
          line,
          sourceId
        })
      }
    )

    host.mainWebContents.emit('did-attach-webview', {}, guest)
    // Re-attaching must be idempotent and keep the listener registered.
    host.mainWebContents.emit('did-attach-webview', {}, guest)
    const listenerCount = guest.listenerCount('console-message')

    const shortMessage = 'hello-short'
    const shortSource = 'https://example.com/app.js'
    guest.emit(
      'console-message',
      { message: shortMessage, level: 'info', lineNumber: 1, sourceId: shortSource },
      1,
      shortMessage,
      1,
      shortSource
    )

    // Place a surrogate pair straddling the 65,536-code-unit boundary so truncation cannot leave a lone surrogate.
    const hugeMessage = `${'a'.repeat(65_535)}😀${'b'.repeat(10_000)}`
    const hugeSource = `data:text/javascript,${'x'.repeat(70_000)}`
    guest.emit(
      'console-message',
      { message: hugeMessage, level: 'info', lineNumber: 2, sourceId: hugeSource },
      1,
      hugeMessage,
      2,
      hugeSource
    )

    // Electron 46+ emits only the details object (without deprecated positional args); also exercise frozen details.
    guest.emit(
      'console-message',
      Object.freeze({
        message: 'c'.repeat(70_000),
        level: 'info',
        lineNumber: 3,
        sourceId: shortSource
      })
    )

    guest.close()
    host.dispose()

    expect(listenerCount).toBe(1)
    expect(forwarded).toEqual([
      {
        detailsMessage: 'hello-short',
        detailsSourceId: 'https://example.com/app.js',
        level: 1,
        message: 'hello-short',
        line: 1,
        sourceId: 'https://example.com/app.js'
      },
      {
        detailsMessage: `${'a'.repeat(65_535)}\u2026`,
        detailsSourceId: `data:text/javascript,${'x'.repeat(65_515)}\u2026`,
        level: 1,
        message: `${'a'.repeat(65_535)}\u2026`,
        line: 2,
        sourceId: `data:text/javascript,${'x'.repeat(65_515)}\u2026`
      },
      {
        detailsMessage: `${'c'.repeat(65_536)}\u2026`,
        detailsSourceId: 'https://example.com/app.js',
        level: undefined,
        message: undefined,
        line: undefined,
        sourceId: undefined
      }
    ])
  })
})
