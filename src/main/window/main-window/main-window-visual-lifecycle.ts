import { ipcMain, nativeTheme, type BrowserWindow } from 'electron'
import { isMacosTahoeOrNewer } from '../desktop-integration/macos-tahoe-release'
import { configurePortableWindowTransitions } from '../presentation/portable-window-transitions'
import {
  titleBarOverlayOptions,
  type TitleBarOverlayColors
} from '../presentation/window-title-bar-overlay'

const activeRepaintJiggles = new WeakSet<BrowserWindow>()
export function forceRepaint(window: BrowserWindow): void {
  // Timers/focus callbacks can run after WebContents dies but before BrowserWindow closes; guard both.
  if (window.isDestroyed() || window.webContents.isDestroyed()) {
    return
  }
  window.webContents.invalidate()
  // macOS 26 scene-backed frame writes deadlock; avoid device-emulation wake traps too. Native shell sizing no longer needs dvh reflow.
  if (isMacosTahoeOrNewer()) {
    return
  }
  if (window.isMaximized() || window.isFullScreen() || activeRepaintJiggles.has(window)) {
    return
  }
  activeRepaintJiggles.add(window)
  // AppKit show/restore dispatch cannot safely mutate its own scene; nudge in a fresh turn.
  setTimeout(() => {
    if (window.isDestroyed()) {
      activeRepaintJiggles.delete(window)
      return
    }
    const [width, height] = window.getSize()
    // Clear the WeakSet even on native failure or this window can never repaint again.
    try {
      window.setSize(width + 1, height)
    } catch {
      activeRepaintJiggles.delete(window)
      return
    }
    setTimeout(() => {
      try {
        if (!window.isDestroyed()) {
          const [currentWidth, currentHeight] = window.getSize()
          // Concurrent user resize owns the final bounds; never restore over it.
          if (currentWidth === width + 1 && currentHeight === height) {
            window.setSize(width, height)
          }
        }
      } finally {
        activeRepaintJiggles.delete(window)
      }
    }, 32)
  }, 0)
}

export function installMacosVisibilityRepaint(window: BrowserWindow): void {
  let delayedRepaintTimer: ReturnType<typeof setTimeout> | null = null
  const repaintAfterVisibilityTransition = (): void => {
    forceRepaint(window)
    if (delayedRepaintTimer) {
      clearTimeout(delayedRepaintTimer)
    }
    // macOS compositor layers can restore late; repaint again after show/restore.
    delayedRepaintTimer = setTimeout(() => {
      delayedRepaintTimer = null
      forceRepaint(window)
    }, 250)
  }
  const clearDelayedRepaint = (): void => {
    if (delayedRepaintTimer) {
      clearTimeout(delayedRepaintTimer)
      delayedRepaintTimer = null
    }
  }

  // Occlusion reveal may emit neither show nor restore; accept only this window's renderer relay.
  const onRendererRevealed = (event: Electron.IpcMainEvent): void => {
    if (window.isDestroyed() || window.webContents.isDestroyed()) {
      return
    }
    if (event.sender !== window.webContents) {
      return
    }
    forceRepaint(window)
  }
  ipcMain.on('ui:window-revealed', onRendererRevealed)

  window.on('restore', repaintAfterVisibilityTransition)
  window.on('show', repaintAfterVisibilityTransition)
  // Occlusion uncover may emit only focus; invalidate without resizing terminals on Cmd+Tab.
  window.on('focus', () => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.invalidate()
    }
  })
  window.on('closed', () => {
    clearDelayedRepaint()
    ipcMain.removeListener('ui:window-revealed', onRendererRevealed)
  })
}

// Center is 18 CSS px × zoom; 12px traffic lights start 6px above it.
export const TITLEBAR_CSS_CENTER = 18
export const TRAFFIC_LIGHT_RADIUS = 6
export const TRAFFIC_LIGHT_X = 16
export const MIN_WIDTH = 600
export const MIN_HEIGHT = 400

type WindowChromeState = TitleBarOverlayColors & { zoomFactor: number; dark: boolean }
const windowChromeStates = new WeakMap<BrowserWindow, WindowChromeState>()
const titleBarOverlayWindows = new WeakSet<BrowserWindow>()

function trafficLightPosition(zoomFactor: number): Electron.Point {
  return {
    x: TRAFFIC_LIGHT_X,
    y: Math.round(TITLEBAR_CSS_CENTER * zoomFactor - TRAFFIC_LIGHT_RADIUS)
  }
}

/** Native window controls do not scale with webFrame zoom; keep them aligned with the zoomed CSS titlebar. */
export function syncWindowChrome(
  win: BrowserWindow,
  reportedZoomFactor: number,
  colors?: TitleBarOverlayColors
): void {
  if (win.isDestroyed() || !Number.isFinite(reportedZoomFactor) || reportedZoomFactor <= 0) {
    return
  }
  if (process.platform !== 'darwin' && !titleBarOverlayWindows.has(win)) {
    return
  }
  const previous = windowChromeStates.get(win)
  // A palette update can carry a zoom sampled before dom-ready restored this window.
  const zoomFactor = colors && previous ? previous.zoomFactor : reportedZoomFactor
  const dark = nativeTheme.shouldUseDarkColors
  // A zoom-only sync keeps the painted colors. An explicit empty palette clears them.
  const { color, symbolColor } = colors ?? previous ?? {}
  const unchanged =
    previous?.zoomFactor === zoomFactor &&
    previous.dark === dark &&
    previous.color === color &&
    previous.symbolColor === symbolColor
  if (process.platform === 'darwin') {
    const position = trafficLightPosition(zoomFactor)
    const current = unchanged ? win.getWindowButtonPosition() : null
    if (current?.x === position.x && current.y === position.y) {
      return
    }
    win.setWindowButtonPosition(position)
    if (!previous) {
      // AppKit can recreate the buttons on fullscreen exit, including after a display change.
      win.on('leave-full-screen', () => {
        const state = windowChromeStates.get(win)
        if (state && !win.isDestroyed()) {
          win.setWindowButtonPosition(trafficLightPosition(state.zoomFactor))
        }
      })
    }
  } else {
    if (unchanged) {
      return
    }
    win.setTitleBarOverlay(titleBarOverlayOptions(dark, zoomFactor, { color, symbolColor }))
  }
  windowChromeStates.set(win, { zoomFactor, dark, color, symbolColor })
}

/** Repaint the overlay buttons when the app theme flips, keeping the current zoom height. */
export function installTitleBarOverlaySync(win: BrowserWindow): void {
  configurePortableWindowTransitions(win)
  titleBarOverlayWindows.add(win)
  const onThemeUpdated = (): void => {
    syncWindowChrome(win, windowChromeStates.get(win)?.zoomFactor ?? 1)
  }
  nativeTheme.on('updated', onThemeUpdated)
  win.on('closed', () => {
    nativeTheme.removeListener('updated', onThemeUpdated)
  })
}
