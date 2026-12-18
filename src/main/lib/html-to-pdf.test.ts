import { EventEmitter } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PROXY_ENV_KEYS } from '../../shared/network/network-proxy'
import { setNetworkProxySettingsSource } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import { isProxySessionRetired } from '../network/proxy-settings'

type WindowOpenHandler = (details: { url: string }) => { action: 'allow' | 'deny' }
type PermissionRequestHandler = (
  webContents: unknown,
  permission: string,
  callback: (granted: boolean) => void
) => void
type PermissionCheckHandler = (webContents: unknown, permission: string) => boolean
type BeforeRequestListener = (
  details: { url: string },
  callback: (response: { cancel?: boolean }) => void
) => void
type ProxyConfig = {
  mode?: 'system' | 'fixed_servers'
  proxyRules?: string
  proxyBypassRules?: string
}

type RecordedExportWindow = {
  options: { webPreferences?: { partition?: string } }
  loadedPath: string | null
  windowOpenHandlerAtLoad: WindowOpenHandler | null
  permissionRequestHandlerAtLoad: PermissionRequestHandler | null
  permissionCheckHandlerAtLoad: PermissionCheckHandler | null
  proxyConfigsAtLoad: ProxyConfig[]
  emitter: EventEmitter
  appliedProxyConfigs: ProxyConfig[]
  clearStorageData: ReturnType<typeof vi.fn<() => Promise<void>>>
  clearCache: ReturnType<typeof vi.fn<() => Promise<void>>>
  closeAllConnections: ReturnType<typeof vi.fn<() => Promise<void>>>
  destroy: ReturnType<typeof vi.fn<() => void>>
  hasBeforeRequestGuard: () => boolean
  probeRequest: (url?: string) => { settled: boolean; response: { cancel?: boolean } | null }
  session: {
    resolveProxy: (url: string) => Promise<string>
    setProxy: (config: ProxyConfig) => Promise<void>
    closeAllConnections: () => Promise<void>
  }
}

type MockState = {
  tempDir: string
  windows: RecordedExportWindow[]
  clearStorageDataError: Error | null
  onSetProxy: ((config: ProxyConfig, window: RecordedExportWindow) => Promise<void> | void) | null
  beforeLoadFile: ((window: RecordedExportWindow, filePath: string) => Promise<void> | void) | null
  onLoad: ((window: RecordedExportWindow, filePath: string) => Promise<void> | void) | null
}

const mockState = vi.hoisted(() => {
  const state: MockState = {
    tempDir: '',
    windows: [],
    clearStorageDataError: null,
    onSetProxy: null,
    beforeLoadFile: null,
    onLoad: null
  }
  return state
})

vi.mock('electron', () => ({
  app: {
    getPath: () => mockState.tempDir
  },
  BrowserWindow: class MockBrowserWindow {
    private destroyed = false
    private readonly emitter = new EventEmitter()
    private windowOpenHandler: WindowOpenHandler | null = null
    private permissionRequestHandler: PermissionRequestHandler | null = null
    private permissionCheckHandler: PermissionCheckHandler | null = null
    private beforeRequestListener: BeforeRequestListener | null = null
    private readonly record: RecordedExportWindow
    readonly webContents: {
      isDestroyed: () => boolean
      session: {
        setPermissionRequestHandler: (handler: PermissionRequestHandler) => void
        setPermissionCheckHandler: (handler: PermissionCheckHandler) => void
        resolveProxy: () => Promise<string>
        setProxy: (config: ProxyConfig) => Promise<void>
        closeAllConnections: () => Promise<void>
        webRequest: { onBeforeRequest: (listener: BeforeRequestListener) => void }
        clearStorageData: () => Promise<void>
        clearCache: () => Promise<void>
      }
      setWindowOpenHandler: (handler: WindowOpenHandler) => void
      on: (event: string, listener: (...args: unknown[]) => void) => void
      once: (event: string, listener: (...args: unknown[]) => void) => void
      off: (event: string, listener: (...args: unknown[]) => void) => void
      removeListener: (event: string, listener: (...args: unknown[]) => void) => void
      mainFrame: { executeJavaScript: () => Promise<void> }
      printToPDF: () => Promise<Buffer>
    }

    constructor(options: { webPreferences?: { partition?: string } }) {
      const clearStorageData = vi.fn<() => Promise<void>>(async () => {
        if (mockState.clearStorageDataError) {
          throw mockState.clearStorageDataError
        }
      })
      const clearCache = vi.fn<() => Promise<void>>(async () => undefined)
      const closeAllConnections = vi.fn<() => Promise<void>>(async () => undefined)
      const destroy = vi.fn<() => void>(() => {
        this.destroyed = true
      })
      const appliedProxyConfigs: ProxyConfig[] = []
      const session = {
        setPermissionRequestHandler: (handler: PermissionRequestHandler): void => {
          this.permissionRequestHandler = handler
        },
        setPermissionCheckHandler: (handler: PermissionCheckHandler): void => {
          this.permissionCheckHandler = handler
        },
        resolveProxy: async (): Promise<string> => 'DIRECT',
        setProxy: async (config: ProxyConfig): Promise<void> => {
          appliedProxyConfigs.push(config)
          await mockState.onSetProxy?.(config, this.record)
        },
        closeAllConnections,
        webRequest: {
          onBeforeRequest: (listener: BeforeRequestListener): void => {
            this.beforeRequestListener = listener
          }
        },
        clearStorageData: (): Promise<void> => this.record.clearStorageData(),
        clearCache: (): Promise<void> => this.record.clearCache()
      }

      this.record = {
        options,
        loadedPath: null,
        windowOpenHandlerAtLoad: null,
        permissionRequestHandlerAtLoad: null,
        permissionCheckHandlerAtLoad: null,
        proxyConfigsAtLoad: [],
        emitter: this.emitter,
        appliedProxyConfigs,
        clearStorageData,
        clearCache,
        closeAllConnections,
        destroy,
        hasBeforeRequestGuard: () => this.beforeRequestListener !== null,
        probeRequest: (url = 'https://images.example.test/pic.png') => {
          const result: { settled: boolean; response: { cancel?: boolean } | null } = {
            settled: false,
            response: null
          }
          if (!this.beforeRequestListener) {
            result.settled = true
            result.response = {}
            return result
          }
          this.beforeRequestListener({ url }, (response) => {
            result.settled = true
            result.response = response
          })
          return result
        },
        session
      }
      this.webContents = {
        isDestroyed: (): boolean => this.destroyed,
        session,
        setWindowOpenHandler: (handler: WindowOpenHandler): void => {
          this.windowOpenHandler = handler
        },
        on: (event: string, listener: (...args: unknown[]) => void): void => {
          this.emitter.on(event, listener)
        },
        once: (event: string, listener: (...args: unknown[]) => void): void => {
          this.emitter.once(event, listener)
        },
        off: (event: string, listener: (...args: unknown[]) => void): void => {
          this.emitter.off(event, listener)
        },
        removeListener: (event: string, listener: (...args: unknown[]) => void): void => {
          this.emitter.removeListener(event, listener)
        },
        mainFrame: {
          executeJavaScript: async (): Promise<void> => undefined
        },
        printToPDF: async (): Promise<Buffer> => Buffer.from('%PDF-1.4')
      }
      mockState.windows.push(this.record)
    }

    loadFile = async (filePath: string): Promise<void> => {
      await mockState.beforeLoadFile?.(this.record, filePath)
      this.record.loadedPath = filePath
      this.record.windowOpenHandlerAtLoad = this.windowOpenHandler
      this.record.permissionRequestHandlerAtLoad = this.permissionRequestHandler
      this.record.permissionCheckHandlerAtLoad = this.permissionCheckHandler
      this.record.proxyConfigsAtLoad = [...this.record.appliedProxyConfigs]
      const loadResponse = await new Promise<{ cancel?: boolean }>((resolve) => {
        if (!this.beforeRequestListener) {
          resolve({})
          return
        }
        this.beforeRequestListener({ url: pathToFileURL(filePath).href }, resolve)
      })
      if (loadResponse.cancel) {
        this.emitter.emit('did-fail-load', {}, -20, 'ERR_BLOCKED_BY_CLIENT')
        return
      }
      await mockState.onLoad?.(this.record, filePath)
      this.emitter.emit('did-finish-load')
    }

    isDestroyed = (): boolean => this.destroyed
    destroy = (): void => {
      this.record.destroy()
    }
  }
}))

import {
  applyProxyToPdfExportSessions,
  htmlToPdf,
  isAllowedPdfExportNavigationUrl
} from './html-to-pdf'

function dispatchMainNavigation(
  emitter: EventEmitter,
  eventName: 'will-navigate' | 'will-redirect',
  url: string
): boolean {
  let prevented = false
  emitter.emit(
    eventName,
    {
      preventDefault: () => {
        prevented = true
      }
    },
    url
  )
  return prevented
}

function dispatchFrameNavigation(
  emitter: EventEmitter,
  isMainFrame: boolean,
  url: string
): boolean {
  let prevented = false
  emitter.emit('will-frame-navigate', {
    isMainFrame,
    url,
    preventDefault: () => {
      prevented = true
    }
  })
  return prevented
}

describe('isAllowedPdfExportNavigationUrl', () => {
  it('allows the exact export temp file URL and same-document anchors', () => {
    const allowed: [string, string, NodeJS.Platform][] = [
      ['file:///tmp/orca-export-1.html', '/tmp/orca-export-1.html', 'linux'],
      ['file:///tmp/orca-export-1.html#heading-2', '/tmp/orca-export-1.html', 'linux'],
      [
        'file:///tmp/my%20temp/orca-export-1.html#section',
        '/tmp/my temp/orca-export-1.html',
        'linux'
      ],
      [
        'file:///C:/Users/Alice%20Smith/Temp/orca-export-1.html',
        'C:\\Users\\Alice Smith\\Temp\\orca-export-1.html',
        'win32'
      ],
      [
        'file:///c:/Users/Alice%20Smith/Temp/orca-export-1.html#top',
        'C:\\Users\\Alice Smith\\Temp\\orca-export-1.html',
        'win32'
      ]
    ]

    for (const [url, tempPath, platform] of allowed) {
      expect(isAllowedPdfExportNavigationUrl(url, tempPath, platform), url).toBe(true)
    }
  })

  it('rejects non-file schemes and malformed URLs', () => {
    const tempPath = '/tmp/orca-export-1.html'
    const blocked = [
      'https://example.com',
      'http://127.0.0.1:8080/',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'about:blank',
      'not a valid url',
      ''
    ]

    for (const url of blocked) {
      expect(isAllowedPdfExportNavigationUrl(url, tempPath, 'linux'), url).toBe(false)
    }
  })

  it('rejects other paths, traversals, query strings, trailing slashes, and remote hosts', () => {
    const posixPath = '/tmp/orca-export-1.html'
    const posixBlocked = [
      'file:///tmp/other.html',
      'file:///tmp/ORCA-EXPORT-1.html',
      'file:///tmp/orca-export-1.html?x=1',
      'file:///tmp/orca-export-1.html?',
      'file:///tmp/orca-export-1.html?#sec',
      'file:///tmp/orca-export-1.html/',
      'file:///tmp/../etc/passwd',
      'file:///tmp/%2e%2e/etc/passwd',
      'file:///tmp/orca-export-1.html%2f..%2fetc%2fpasswd',
      'file://evil.com/tmp/orca-export-1.html',
      'file://user:pass@/tmp/orca-export-1.html'
    ]
    for (const url of posixBlocked) {
      expect(isAllowedPdfExportNavigationUrl(url, posixPath, 'linux'), url).toBe(false)
    }

    const winPath = 'C:\\Users\\Alice\\Temp\\orca-export-1.html'
    const winBlocked = [
      'file:///D:/Users/Alice/Temp/orca-export-1.html',
      'file:///C:/Users/Alice/Temp/../../Windows/win.ini',
      'file:///C:/Users/Alice/Temp/orca-export-1.html%5c..%5cother.html',
      'file://evil.com/share/orca-export-1.html',
      'file:////evil.com/share/orca-export-1.html'
    ]
    for (const url of winBlocked) {
      expect(isAllowedPdfExportNavigationUrl(url, winPath, 'win32'), url).toBe(false)
    }
  })
})

describe('htmlToPdf window hardening', () => {
  beforeEach(async () => {
    for (const key of PROXY_ENV_KEYS) {
      vi.stubEnv(key, undefined)
    }
    setNetworkProxySettingsSource(null)
    mockState.tempDir = await mkdtemp(join(tmpdir(), 'orca-html-to-pdf-test-'))
    mockState.windows = []
    mockState.clearStorageDataError = null
    mockState.onSetProxy = null
    mockState.beforeLoadFile = null
    mockState.onLoad = null
  })

  afterEach(async () => {
    mockState.onSetProxy = null
    mockState.beforeLoadFile = null
    mockState.onLoad = null
    setNetworkProxySettingsSource(null)
    vi.useRealTimers()
    vi.unstubAllEnvs()
    await rm(mockState.tempDir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('isolates each export in an ephemeral partition and cleans up session data', async () => {
    await htmlToPdf('<h1>First</h1>')
    await htmlToPdf('<h1>Second</h1>')

    expect(mockState.windows).toHaveLength(2)
    const [first, second] = mockState.windows
    const firstPartition = first.options.webPreferences?.partition
    const secondPartition = second.options.webPreferences?.partition

    expect(firstPartition).toMatch(/^orca-export-[0-9a-f-]+$/i)
    expect(secondPartition).toMatch(/^orca-export-[0-9a-f-]+$/i)
    expect(firstPartition?.startsWith('persist:')).toBe(false)
    expect(secondPartition?.startsWith('persist:')).toBe(false)
    expect(firstPartition).not.toBe(secondPartition)

    const grantCallback = vi.fn()
    first.permissionRequestHandlerAtLoad?.({}, 'notifications', grantCallback)
    expect(grantCallback).toHaveBeenCalledWith(false)
    expect(first.permissionCheckHandlerAtLoad?.({}, 'notifications')).toBe(false)

    expect(first.destroy).toHaveBeenCalledOnce()
    expect(first.clearStorageData).toHaveBeenCalledOnce()
    expect(first.clearCache).toHaveBeenCalledOnce()
    expect(isProxySessionRetired(first.session)).toBe(true)
    expect(await readdir(mockState.tempDir)).toEqual([])
  })

  it('keeps export succeeding when best-effort session cleanup rejects', async () => {
    mockState.clearStorageDataError = new Error('storage clear failed')

    const pdf = await htmlToPdf('<h1>Hello</h1>')
    expect(pdf.toString('utf8')).toBe('%PDF-1.4')
  })

  it('denies all popups before loading the export file', async () => {
    await htmlToPdf('<h1>Popup test</h1>')

    const win = mockState.windows[0]
    const openHandler = win.windowOpenHandlerAtLoad
    expect(openHandler).not.toBeNull()
    expect(openHandler?.({ url: 'https://example.com' })).toEqual({ action: 'deny' })
    expect(openHandler?.({ url: 'about:blank' })).toEqual({ action: 'deny' })
    expect(openHandler?.({ url: 'file:///etc/passwd' })).toEqual({ action: 'deny' })
  })

  it('blocks disallowed navigation and redirects before load and removes listeners', async () => {
    let checkedAtLoad = false

    mockState.onLoad = (win, filePath) => {
      checkedAtLoad = true
      expect(win.emitter.listenerCount('will-navigate')).toBe(1)
      expect(win.emitter.listenerCount('will-redirect')).toBe(1)
      expect(win.emitter.listenerCount('will-frame-navigate')).toBe(1)

      const tempHref = pathToFileURL(filePath).href
      const siblingHref = pathToFileURL(join(mockState.tempDir, 'other.html')).href
      const events: ('will-navigate' | 'will-redirect')[] = ['will-navigate', 'will-redirect']

      for (const eventName of events) {
        expect(dispatchMainNavigation(win.emitter, eventName, tempHref)).toBe(false)
        expect(dispatchMainNavigation(win.emitter, eventName, `${tempHref}#section`)).toBe(false)
        expect(dispatchMainNavigation(win.emitter, eventName, 'https://example.com')).toBe(true)
        expect(dispatchMainNavigation(win.emitter, eventName, siblingHref)).toBe(true)
        expect(dispatchMainNavigation(win.emitter, eventName, `${tempHref}?evil=1`)).toBe(true)
        expect(
          dispatchMainNavigation(win.emitter, eventName, 'data:text/html,<script>alert(1)</script>')
        ).toBe(true)
        expect(dispatchMainNavigation(win.emitter, eventName, 'javascript:alert(1)')).toBe(true)
        expect(dispatchMainNavigation(win.emitter, eventName, 'not a valid url')).toBe(true)
      }

      expect(dispatchFrameNavigation(win.emitter, false, 'https://example.com')).toBe(true)
      expect(dispatchFrameNavigation(win.emitter, false, siblingHref)).toBe(true)
      expect(dispatchFrameNavigation(win.emitter, true, tempHref)).toBe(false)
    }

    await htmlToPdf('<h1>Nav test</h1>')

    expect(checkedAtLoad).toBe(true)
    const win = mockState.windows[0]
    expect(win.emitter.listenerCount('will-navigate')).toBe(0)
    expect(win.emitter.listenerCount('will-redirect')).toBe(0)
    expect(win.emitter.listenerCount('will-frame-navigate')).toBe(0)
  })

  it('guards remote traffic during proxy setup, answers proxy login, and retires proxy', async () => {
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: 'http://alice:secret@corp-proxy.test:8080',
      httpProxyBypassRules: 'localhost'
    }))

    const setProxyStarted = Promise.withResolvers<void>()
    const finishSetProxy = Promise.withResolvers<void>()
    const loadEntered = Promise.withResolvers<void>()
    const finishLoad = Promise.withResolvers<void>()
    let loginCallbackArgs: (string | undefined)[] = []
    let loginPrevented = false

    mockState.onSetProxy = async (config) => {
      if (config.mode === 'fixed_servers') {
        setProxyStarted.resolve()
        await finishSetProxy.promise
      }
    }
    mockState.onLoad = async () => {
      loadEntered.resolve()
      await finishLoad.promise
    }

    const exportPromise = htmlToPdf('<img src="https://images.example.test/pic.png" />')
    await Promise.all([setProxyStarted.promise, loadEntered.promise])

    const win = mockState.windows[0]
    expect(win.hasBeforeRequestGuard()).toBe(true)
    expect(win.loadedPath).not.toBeNull()
    if (!win.loadedPath) {
      throw new Error('Expected loaded temp path')
    }
    expect(win.probeRequest(pathToFileURL(win.loadedPath).href)).toEqual({
      settled: true,
      response: {}
    })
    const heldRemoteProbe = win.probeRequest('https://images.example.test/pic.png')
    expect(heldRemoteProbe.settled).toBe(false)

    finishSetProxy.resolve()
    await vi.waitFor(() => expect(heldRemoteProbe.settled).toBe(true))
    expect(heldRemoteProbe).toEqual({ settled: true, response: {} })
    expect(win.appliedProxyConfigs).toEqual([
      {
        mode: 'fixed_servers',
        proxyRules: 'http://corp-proxy.test:8080',
        proxyBypassRules: 'localhost'
      }
    ])

    const event = {
      defaultPrevented: false,
      preventDefault: () => {
        event.defaultPrevented = true
        loginPrevented = true
      }
    }
    win.emitter.emit(
      'login',
      event,
      { url: 'https://images.example.test/pic.png' },
      { isProxy: true, host: 'corp-proxy.test', port: 8080, scheme: 'basic', realm: '' },
      (username?: string, password?: string) => {
        loginCallbackArgs = [username, password]
      }
    )

    finishLoad.resolve()
    await exportPromise

    expect(loginPrevented).toBe(true)
    expect(loginCallbackArgs).toEqual(['alice', 'secret'])
    expect(win.emitter.listenerCount('login')).toBe(0)
    expect(isProxySessionRetired(win.session)).toBe(true)
    expect(win.appliedProxyConfigs.at(-1)).toEqual({ mode: 'system' })
    expect(win.closeAllConnections).toHaveBeenCalled()
  })

  it('allows temp document load while keeping remote requests fail-closed when proxy fails', async () => {
    vi.useFakeTimers()
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    setNetworkProxySettingsSource(() => ({ httpProxyUrl: 'http://broken-proxy.test:8080' }))

    const firstAttempt = Promise.withResolvers<void>()
    const proxyFailed = Promise.withResolvers<void>()
    let tempProbeAtLoad: { settled: boolean; response: { cancel?: boolean } | null } | null = null
    let remoteProbeAtLoad: { settled: boolean; response: { cancel?: boolean } | null } | null = null
    let siblingFileProbeAtLoad: {
      settled: boolean
      response: { cancel?: boolean } | null
    } | null = null

    mockState.onSetProxy = async (config) => {
      if (config.mode === 'fixed_servers') {
        firstAttempt.resolve()
        throw new Error('proxy setup failed')
      }
    }
    mockState.beforeLoadFile = async () => {
      await proxyFailed.promise
    }
    mockState.onLoad = (win, filePath) => {
      tempProbeAtLoad = win.probeRequest(pathToFileURL(filePath).href)
      remoteProbeAtLoad = win.probeRequest('https://example.com/diagram.png')
      siblingFileProbeAtLoad = win.probeRequest(
        pathToFileURL(join(mockState.tempDir, 'other.html')).href
      )
    }

    const exportPromise = htmlToPdf('<h1>Offline</h1>')
    await firstAttempt.promise
    await vi.advanceTimersByTimeAsync(200)
    proxyFailed.resolve()
    const pdf = await exportPromise

    expect(pdf.toString('utf8')).toBe('%PDF-1.4')
    expect(tempProbeAtLoad).toEqual({ settled: true, response: {} })
    expect(remoteProbeAtLoad).toEqual({ settled: true, response: { cancel: true } })
    expect(siblingFileProbeAtLoad).toEqual({ settled: true, response: { cancel: true } })
    expect(warnSpy).toHaveBeenCalledWith(
      '[export] failed to apply network proxy settings to PDF export session'
    )
  })

  it('completes text-only export without waiting when proxy initialization stalls', async () => {
    setNetworkProxySettingsSource(() => ({ httpProxyUrl: 'http://stalled-proxy.test:8080' }))

    const stalledProxy = Promise.withResolvers<void>()
    let remoteProbeAtLoad: { settled: boolean; response: { cancel?: boolean } | null } | null = null
    mockState.onSetProxy = async (config) => {
      if (config.mode === 'fixed_servers') {
        await stalledProxy.promise
      }
    }
    mockState.onLoad = (win) => {
      remoteProbeAtLoad = win.probeRequest('https://example.com/diagram.png')
      expect(remoteProbeAtLoad.settled).toBe(false)
    }

    const pdf = await htmlToPdf('<h1>Offline text only</h1>')
    expect(pdf.toString('utf8')).toBe('%PDF-1.4')
    const win = mockState.windows[0]
    expect(isProxySessionRetired(win.session)).toBe(true)
    expect(win.probeRequest('https://example.com/after-retire.png')).toEqual({
      settled: true,
      response: { cancel: true }
    })

    stalledProxy.resolve()
    await vi.waitFor(() => expect(remoteProbeAtLoad?.settled).toBe(true))
    expect(remoteProbeAtLoad).toEqual({ settled: true, response: { cancel: true } })
  })

  it('applies live proxy updates to active export sessions and holds traffic during transitions', async () => {
    setNetworkProxySettingsSource(() => ({ httpProxyUrl: 'http://proxy-1.test:8080' }))

    const loadEntered = Promise.withResolvers<void>()
    const finishLoad = Promise.withResolvers<void>()
    const secondProxyStarted = Promise.withResolvers<void>()
    const finishSecondProxy = Promise.withResolvers<void>()

    mockState.onSetProxy = async (config) => {
      if (config.proxyRules === 'http://proxy-2.test:8080') {
        secondProxyStarted.resolve()
        await finishSecondProxy.promise
      }
    }
    mockState.onLoad = async () => {
      loadEntered.resolve()
      await finishLoad.promise
    }

    const exportPromise = htmlToPdf('<h1>In flight</h1>')
    await loadEntered.promise

    const win = mockState.windows[0]
    await vi.waitFor(() => expect(win.appliedProxyConfigs).toHaveLength(1))

    const updatePromise = applyProxyToPdfExportSessions({
      httpProxyUrl: 'http://proxy-2.test:8080'
    })
    const heldProbe = win.probeRequest('https://example.com/diagram.png')
    expect(heldProbe.settled).toBe(false)

    await secondProxyStarted.promise
    finishSecondProxy.resolve()
    await updatePromise
    await Promise.resolve()

    expect(heldProbe).toEqual({ settled: true, response: {} })
    expect(win.appliedProxyConfigs.map((config) => config.proxyRules)).toEqual([
      'http://proxy-1.test:8080',
      'http://proxy-2.test:8080'
    ])

    finishLoad.resolve()
    await exportPromise
    expect(isProxySessionRetired(win.session)).toBe(true)
  })
})
