import { EventEmitter } from 'node:events'
import { nativeTheme, type BrowserWindow, type Point, type TitleBarOverlayOptions } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDetachedNativeSettingsProjection } from '../../core-desktop/native-settings-projection'
import { installMainWindowStateLifecycle } from './main-window-state-lifecycle'
import { installTitleBarOverlaySync, syncWindowChrome } from './main-window-visual-lifecycle'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: new EventEmitter(),
    nativeTheme: Object.assign(new EventEmitter(), { shouldUseDarkColors: false })
  }
})

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function createZoomWebContents() {
  const levels: number[] = []
  return Object.assign(new EventEmitter(), {
    levels,
    getZoomLevel: () => levels.at(-1) ?? 0,
    setZoomLevel: (level: number) => levels.push(level),
    send: vi.fn()
  })
}

function installZoomLifecycle(mainWindow: BrowserWindow) {
  const nativeSettings = createDetachedNativeSettingsProjection('')
  const lifecycle = installMainWindowStateLifecycle({
    mainWindow,
    nativeSettings,
    revealOnDidFinishLoad: false,
    savedMaximized: false,
    savedFullScreen: false
  })
  return { nativeSettings, lifecycle }
}

// Per-window zoom (#59055) and painted overlays (#64840) used to rewrite matching native state at startup.
it('restores only changed levels and preserves painted colors through reload and theme changes', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32' })
  const overlays: TitleBarOverlayOptions[] = []
  const webContents = createZoomWebContents()
  const win = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: () => false,
    setTitleBarOverlay: (options: TitleBarOverlayOptions) => overlays.push(options)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the load and overlay events run.
  const mainWindow = win as unknown as BrowserWindow
  installTitleBarOverlaySync(mainWindow)
  const { nativeSettings, lifecycle } = installZoomLifecycle(mainWindow)
  try {
    webContents.emit('dom-ready')
    syncWindowChrome(mainWindow, 1, { color: '#123456' })
    syncWindowChrome(mainWindow, 1, { color: '#123456' })
    await nativeSettings.requestCoreWrite({ kind: 'ui', updates: { uiZoomLevel: 1 } })
    webContents.emit('dom-ready')
    webContents.emit('dom-ready')
    Object.assign(nativeTheme, { shouldUseDarkColors: true })
    nativeTheme.emit('updated')
    nativeTheme.emit('updated')
    // The renderer sampled 1x before main restored 120%.
    syncWindowChrome(mainWindow, 1, { color: '#123456', symbolColor: '#abcdef' })
    syncWindowChrome(mainWindow, 1, {})

    expect(webContents.levels).toEqual([1])
    expect(overlays).toEqual([
      { height: 35, color: '#f5f5f5', symbolColor: '#0a0a0a' },
      { height: 35, color: '#123456', symbolColor: '#0a0a0a' },
      { height: 42, color: '#123456', symbolColor: '#0a0a0a' },
      { height: 42, color: '#123456', symbolColor: '#f0f0f0' },
      { height: 42, color: '#123456', symbolColor: '#abcdef' },
      { height: 42, color: '#2a2a2a', symbolColor: '#f0f0f0' }
    ])
  } finally {
    lifecycle.clearInitialRevealFallbackTimer()
    lifecycle.dispose()
    win.emit('closed')
    Object.assign(nativeTheme, { shouldUseDarkColors: false })
  }
})

it('repairs lost traffic lights and retains the clamped startup zoom after fullscreen', async () => {
  vi.stubGlobal('process', { ...process, platform: 'darwin' })
  const positions: Point[] = []
  let position: Point | null = null
  const webContents = createZoomWebContents()
  const win = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: () => false,
    getWindowButtonPosition: () => position,
    setWindowButtonPosition: (point: Point) => {
      positions.push(point)
      position = point
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only load, button positioning and fullscreen events run.
  const window = win as unknown as BrowserWindow
  syncWindowChrome(window, 1)
  syncWindowChrome(window, 1)
  expect(positions).toEqual([{ x: 16, y: 12 }])
  position = null
  syncWindowChrome(window, 1)
  expect(position).toEqual({ x: 16, y: 12 })
  const { nativeSettings, lifecycle } = installZoomLifecycle(window)
  try {
    await nativeSettings.requestCoreWrite({ kind: 'ui', updates: { uiZoomLevel: 10 } })
    webContents.emit('dom-ready')
    expect(webContents.getZoomLevel()).toBe(5)
    expect(position).toEqual({ x: 16, y: 39 })
    positions.length = 0
    win.emit('leave-full-screen')
    expect(positions).toEqual([{ x: 16, y: 39 }])
  } finally {
    lifecycle.dispose()
  }
})
