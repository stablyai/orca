import { EventEmitter } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type WindowOpenHandler = (details: { url: string }) => { action: 'allow' | 'deny' }
type PermissionRequestHandler = (
  webContents: unknown,
  permission: string,
  callback: (granted: boolean) => void
) => void
type PermissionCheckHandler = (webContents: unknown, permission: string) => boolean

type RecordedExportWindow = {
  options: { webPreferences?: { partition?: string } }
  loadedPath: string | null
  windowOpenHandlerAtLoad: WindowOpenHandler | null
  permissionRequestHandlerAtLoad: PermissionRequestHandler | null
  permissionCheckHandlerAtLoad: PermissionCheckHandler | null
  emitter: EventEmitter
  clearStorageData: ReturnType<typeof vi.fn<() => Promise<void>>>
  clearCache: ReturnType<typeof vi.fn<() => Promise<void>>>
  destroy: ReturnType<typeof vi.fn<() => void>>
}

type MockState = {
  tempDir: string
  windows: RecordedExportWindow[]
  clearStorageDataError: Error | null
  onLoad: ((window: RecordedExportWindow, filePath: string) => void) | null
}

const mockState = vi.hoisted(() => {
  const state: MockState = {
    tempDir: '',
    windows: [],
    clearStorageDataError: null,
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
    private readonly record: RecordedExportWindow

    constructor(options: { webPreferences?: { partition?: string } }) {
      const clearStorageData = vi.fn<() => Promise<void>>(async () => {
        if (mockState.clearStorageDataError) {
          throw mockState.clearStorageDataError
        }
      })
      const clearCache = vi.fn<() => Promise<void>>(async () => undefined)
      const destroy = vi.fn<() => void>(() => {
        this.destroyed = true
      })

      this.record = {
        options,
        loadedPath: null,
        windowOpenHandlerAtLoad: null,
        permissionRequestHandlerAtLoad: null,
        permissionCheckHandlerAtLoad: null,
        emitter: this.emitter,
        clearStorageData,
        clearCache,
        destroy
      }
      mockState.windows.push(this.record)
    }

    webContents = {
      isDestroyed: (): boolean => this.destroyed,
      session: {
        setPermissionRequestHandler: (handler: PermissionRequestHandler): void => {
          this.permissionRequestHandler = handler
        },
        setPermissionCheckHandler: (handler: PermissionCheckHandler): void => {
          this.permissionCheckHandler = handler
        },
        clearStorageData: (): Promise<void> => this.record.clearStorageData(),
        clearCache: (): Promise<void> => this.record.clearCache()
      },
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

    loadFile = async (filePath: string): Promise<void> => {
      this.record.loadedPath = filePath
      this.record.windowOpenHandlerAtLoad = this.windowOpenHandler
      this.record.permissionRequestHandlerAtLoad = this.permissionRequestHandler
      this.record.permissionCheckHandlerAtLoad = this.permissionCheckHandler
      mockState.onLoad?.(this.record, filePath)
      this.emitter.emit('did-finish-load')
    }

    isDestroyed = (): boolean => this.destroyed
    destroy = (): void => {
      this.record.destroy()
    }
  }
}))

import { htmlToPdf, isAllowedPdfExportNavigationUrl } from './html-to-pdf'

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
    mockState.tempDir = await mkdtemp(join(tmpdir(), 'orca-html-to-pdf-test-'))
    mockState.windows = []
    mockState.clearStorageDataError = null
    mockState.onLoad = null
  })

  afterEach(async () => {
    mockState.onLoad = null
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
})
