import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { session } from 'electron'
import { ORCA_BROWSER_PARTITION } from '../../../shared/browser/browser-session-partition'
import { DOC_PREVIEW_PARTITION } from '../../../shared/document-preview/doc-preview-scheme'
import { browserRouteSessionRegistry } from '../../browser/routing/sessions/browser-route-session-runtime'
import { installMainWindowWebviewSecurity } from './main-window-webview-security'

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  const sessions = new Map<
    string,
    { partition: string; extensions: { getExtension: () => null } }
  >()
  const getSession = (partition: string) => {
    let existing = sessions.get(partition)
    if (!existing) {
      existing = { partition, extensions: { getExtension: () => null } }
      sessions.set(partition, existing)
    }
    return existing
  }
  const app = Object.assign(new Emitter(), {
    isPackaged: true,
    getPath: () => '/tmp/orca-test-userdata'
  })
  const ipcMain = new Emitter()
  const nativeTheme = new Emitter()
  return {
    app,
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
    dispose() {
      webContents.close()
    }
  }
}

describe('main window webview WebRTC IP handling policy boundary', () => {
  const cleanups: (() => void)[] = []

  afterEach(() => {
    vi.restoreAllMocks()
    for (const cleanup of cleanups.splice(0)) {
      cleanup()
    }
  })

  it('resets local browser profile guests to default while keeping the main window strict', () => {
    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    const localGuest = host.attachGuest(ORCA_BROWSER_PARTITION, 'https://example.com')
    cleanups.push(() => localGuest.close())

    expect(host.mainWebContents.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(localGuest.getWebRTCIPHandlingPolicy()).toBe('default')
  })

  it('keeps disable_non_proxied_udp for route, doc preview, and unrecognized non-profile guests', () => {
    const routePartition = `persist:orca-browser-v1-${'a'.repeat(64)}`
    const routeSession = session.fromPartition(routePartition)
    const sshPartition = `persist:orca-browser-v1-${'b'.repeat(64)}`
    vi.spyOn(browserRouteSessionRegistry, 'getPartitionForSession').mockImplementation(
      (candidate) => (candidate === routeSession ? routePartition : null)
    )

    const host = createWindowWithWebviewSecurity()
    cleanups.push(() => host.dispose())

    const routeGuest = host.attachGuest(routePartition, 'about:blank')
    const sshGuest = host.attachGuest(sshPartition, 'https://remote.internal')
    const docPreviewGuest = host.attachGuest(
      DOC_PREVIEW_PARTITION,
      'orca-preview://grant/index.html'
    )
    const unknownGuest = host.attachGuest('persist:unrecognized-partition', 'https://example.com')
    cleanups.push(
      () => routeGuest.close(),
      () => sshGuest.close(),
      () => docPreviewGuest.close(),
      () => unknownGuest.close()
    )

    expect(routeGuest.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(sshGuest.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(docPreviewGuest.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
    expect(unknownGuest.getWebRTCIPHandlingPolicy()).toBe('disable_non_proxied_udp')
  })
})
