import type { BrowserWindowConstructorOptions } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMainWindow } from './createMainWindow'
import { openAppWindow } from './app-window-factory'

const windowMocks = vi.hoisted(
  (): { createdOptions: (BrowserWindowConstructorOptions | undefined)[] } => ({
    createdOptions: []
  })
)

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  let nextWebContentsId = 1
  class FakeWebContents extends EventEmitter {
    id = nextWebContentsId++
    zoomLevel = 0
    session = { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() }
    getZoomLevel = (): number => this.zoomLevel
    setZoomLevel = (level: number): void => void (this.zoomLevel = level)
    setWindowOpenHandler = vi.fn()
    setWebRTCIPHandlingPolicy = vi.fn()
    setBackgroundThrottling = vi.fn()
    getURL = (): string => ''
    isDestroyed = (): boolean => false
    invalidate = vi.fn()
    send = vi.fn()
  }
  class FakeBrowserWindow extends EventEmitter {
    webContents = new FakeWebContents()
    constructor(options?: BrowserWindowConstructorOptions) {
      super()
      windowMocks.createdOptions.push(options)
    }
    isDestroyed = (): boolean => false
    isFocused = (): boolean => false
    isVisible = (): boolean => true
    isMinimized = (): boolean => false
    isMaximized = (): boolean => false
    isFullScreen = (): boolean => false
    getBounds = () => ({ x: 0, y: 0, width: 1200, height: 800 })
    getWindowButtonPosition = () => ({ x: 16, y: 12 })
    setWindowButtonPosition = vi.fn()
    loadFile = vi.fn(async () => {})
    loadURL = vi.fn(async () => {})
    setTitle = vi.fn()
    setTitleBarOverlay = vi.fn()
  }
  return {
    app: {
      isPackaged: true,
      dock: { setBadge: vi.fn() },
      getPath: () => '/tmp',
      on: vi.fn(),
      off: vi.fn(),
      removeListener: vi.fn()
    },
    BrowserWindow: FakeBrowserWindow,
    ipcMain: new EventEmitter(),
    nativeTheme: Object.assign(new EventEmitter(), {
      shouldUseDarkColors: false,
      prefersReducedTransparency: false
    }),
    powerMonitor: new EventEmitter(),
    screen: {
      getPrimaryDisplay: () => ({ workAreaSize: { width: 1440, height: 900 } }),
      getAllDisplays: () => []
    }
  }
})

const opened: Electron.BrowserWindow[] = []

describe('host window HTML fullscreen resize preference', () => {
  afterEach(() => {
    for (const window of opened.splice(0)) {
      window.emit('closed')
    }
    windowMocks.createdOptions.length = 0
  })

  it('disables HTML fullscreen window resize on the main window', () => {
    opened.push(createMainWindow(null, { deferLoad: true }))
    const options = windowMocks.createdOptions.at(-1)
    expect(options?.webPreferences?.webviewTag).toBe(true)
    expect(options?.webPreferences?.disableHtmlFullscreenWindowResize).toBe(true)
  })

  it('disables HTML fullscreen window resize on secondary full windows but omits it on companion windows', () => {
    opened.push(
      openAppWindow({
        kind: 'workspace',
        html: 'index.html',
        restore: 'none',
        title: () => 'Orca',
        size: { width: 1000, height: 700, minWidth: 600, minHeight: 400 },
        nativeSettings: null
      })
    )
    const fullOptions = windowMocks.createdOptions.at(-1)
    expect(fullOptions?.webPreferences?.webviewTag).toBe(true)
    expect(fullOptions?.webPreferences?.disableHtmlFullscreenWindowResize).toBe(true)

    opened.push(
      openAppWindow({
        kind: 'dashboard',
        html: 'popout.html',
        restore: 'none',
        title: () => 'Dashboard',
        size: { width: 800, height: 600, minWidth: 400, minHeight: 300 },
        nativeSettings: null
      })
    )
    const companionOptions = windowMocks.createdOptions.at(-1)
    expect(companionOptions?.webPreferences?.webviewTag).toBe(false)
    expect(companionOptions?.webPreferences?.disableHtmlFullscreenWindowResize).toBeUndefined()
  })
})
