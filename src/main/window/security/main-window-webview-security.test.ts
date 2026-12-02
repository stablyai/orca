import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { app, session } from 'electron'
import { ORCA_BROWSER_PARTITION } from '../../../shared/browser/browser-session-partition'
import { DOC_PREVIEW_PARTITION } from '../../../shared/document-preview/doc-preview-scheme'
import { browserRouteSessionRegistry } from '../../browser/routing/sessions/browser-route-session-runtime'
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
    getPath: () => '/tmp/orca-test-userdata'
  })
  const ipcMain = new Emitter()
  const nativeTheme = new Emitter()
  return {
    app: mockApp,
    ipcMain,
    nativeTheme,
    session: {
      defaultSession: getSession(''),
      fromPartition: getSession
    },
    webContents: {
      fromId: () => undefined,
      getAllWebContents: () => []
    }
  }
})

type WebRtcPolicy = 'default' | 'default_public_interface_only' | 'disable_non_proxied_udp'

let nextWebContentsId = 100

class FakeWebContents extends EventEmitter {
  readonly id = nextWebContentsId++
  readonly session: Electron.Session
  readonly debugger = Object.assign(new EventEmitter(), { isAttached: () => false })
  readonly navigationHistory = { canGoBack: () => false, canGoForward: () => false }
  readonly mainFrame = {
    frameTreeNodeId: 1,
    url: 'about:blank',
    name: '',
    isDestroyed: () => false
  }
  private destroyed = false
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
  }

  getType = (): string => (this.hostWebContents ? 'webview' : 'window')
  isDestroyed = (): boolean => this.destroyed
  isCrashed = (): boolean => false
  getURL = (): string => this.currentUrl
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

    // Once proxy resolution settles as direct, active and newly attached local guests use default.
    await applyProxySettingsToSession(localSession, {}, { env: {} })
    const localGuest = host.attachGuest(ORCA_BROWSER_PARTITION, 'https://example.com')
    cleanups.push(() => localGuest.close())

    expect(host.mainWebContents.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(unverifiedGuest.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(unverifiedPopup.getWebRTCIPHandlingPolicy()).toBe('default')
    // A new guest stays fenced until the session confirms no system proxy appeared since.
    expect(localGuest.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    await vi.waitFor(() => expect(localGuest.getWebRTCIPHandlingPolicy()).toBe('default'))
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

  it('re-fences open local profile tabs and popups on live proxy transitions and post-startup system proxy changes', async () => {
    const localSession = getFakeSession(ORCA_BROWSER_PARTITION)
    await applyProxySettingsToSession(localSession, {}, { env: {} })

    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    const tab = host.attachGuest(ORCA_BROWSER_PARTITION, 'https://example.com')
    const popup = host.createPopupWindow(ORCA_BROWSER_PARTITION, 'https://example.com')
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
    expect(tab.getWebRTCIPHandlingPolicy()).toBe('default')
    expect(popup.getWebRTCIPHandlingPolicy()).toBe('default')

    // An OS system proxy enabled after startup fences every guest on the next page load.
    localSession.resolveProxyMock.mockResolvedValue('PROXY post-startup.example:8080')
    tab.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    await vi.waitFor(() => {
      expect(tab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
      expect(popup.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    })

    // Turning it off again restores default on the next attach.
    localSession.resolveProxyMock.mockResolvedValue('DIRECT')
    const laterTab = host.attachGuest(ORCA_BROWSER_PARTITION, 'https://example.com')
    cleanups.push(() => laterTab.close())
    expect(laterTab.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    await vi.waitFor(() => {
      expect(tab.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(popup.getWebRTCIPHandlingPolicy()).toBe('default')
      expect(laterTab.getWebRTCIPHandlingPolicy()).toBe('default')
    })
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
})
