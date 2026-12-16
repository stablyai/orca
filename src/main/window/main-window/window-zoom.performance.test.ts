import { EventEmitter } from 'node:events'
import { nativeTheme, type BrowserWindow, type Point, type TitleBarOverlayOptions } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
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

afterEach(() => {
  vi.unstubAllGlobals()
})

// Per-window zoom (#59055) and painted overlays (#64840) used to rewrite matching native state at startup.
it('restores only changed levels and preserves painted colors through reload and theme changes', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32' })
  const levels: number[] = []
  const overlays: TitleBarOverlayOptions[] = []
  const webContents = Object.assign(new EventEmitter(), {
    getZoomLevel: () => levels.at(-1) ?? 0,
    setZoomLevel: (level: number) => levels.push(level)
  })
  const win = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: () => false,
    setTitleBarOverlay: (options: TitleBarOverlayOptions) => overlays.push(options)
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the load and overlay events run.
  const mainWindow = win as unknown as BrowserWindow
  const nativeSettings = createDetachedNativeSettingsProjection('')
  installTitleBarOverlaySync(mainWindow)
  const lifecycle = installMainWindowStateLifecycle({
    mainWindow,
    nativeSettings,
    revealOnDidFinishLoad: false,
    savedMaximized: false,
    savedFullScreen: false
  })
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
    syncWindowChrome(mainWindow, 1.2, { color: '#123456', symbolColor: '#abcdef' })
    syncWindowChrome(mainWindow, 1.2, {})

    expect(levels).toEqual([1])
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

it('repairs a lost traffic light position and restores the latest zoom after fullscreen', () => {
  vi.stubGlobal('process', { ...process, platform: 'darwin' })
  const positions: Point[] = []
  let position: Point | null = null
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    getWindowButtonPosition: () => position,
    setWindowButtonPosition: (point: Point) => {
      positions.push(point)
      position = point
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only native button positioning and fullscreen events run.
  const window = win as unknown as BrowserWindow
  syncWindowChrome(window, 1)
  syncWindowChrome(window, 1)
  expect(positions).toEqual([{ x: 16, y: 12 }])
  position = null
  syncWindowChrome(window, 1)
  expect(position).toEqual({ x: 16, y: 12 })
  syncWindowChrome(window, 1.2)
  position = null
  win.emit('leave-full-screen')
  expect(position).toEqual({ x: 16, y: 16 })
})
