import { app, ipcMain, Menu, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import { fullAppWindows, windowOfSender, type AppWindowEntry } from './app-window-registry'
import { syncWindowChrome } from './main-window/main-window-visual-lifecycle'
import type { TitleBarOverlayColors } from './presentation/window-title-bar-overlay'

const ACCESSIBILITY_SETTLE_CHECK_MS = 3_000

let installed = false
let openSettingsHandler: (() => void) | null = null
let lastAccessibilitySupportEnabled: boolean | null = null
let accessibilitySettleTimer: ReturnType<typeof setTimeout> | null = null
const mainCloseRequestHandlers = new Map<number, () => void>()

function readAccessibilitySupportEnabled(): boolean {
  return (
    typeof app?.isReady === 'function' &&
    app.isReady() &&
    typeof app.isAccessibilitySupportEnabled === 'function' &&
    app.isAccessibilitySupportEnabled()
  )
}

function broadcastAccessibilitySupport(next = readAccessibilitySupportEnabled()): void {
  if (lastAccessibilitySupportEnabled === next) {
    return
  }
  lastAccessibilitySupportEnabled = next
  for (const entry of fullAppWindows()) {
    entry.window.webContents.send('ui:accessibility-support-changed', next)
  }
}

export function setAppWindowOpenSettingsHandler(handler: (() => void) | null): void {
  openSettingsHandler = handler
}

function fullSenderWindow(event: IpcMainEvent | IpcMainInvokeEvent): AppWindowEntry | null {
  const entry = windowOfSender(event.sender)
  if (!entry || entry.trust !== 'full' || entry.window.isDestroyed()) {
    return null
  }
  return entry
}

/** Register main's custom close-request flow (tray guard + unsaved-work confirmation) for its WebContents. */
export function registerMainWindowRequestCloseHandler(
  webContentsId: number,
  handler: () => void
): () => void {
  mainCloseRequestHandlers.set(webContentsId, handler)
  return () => {
    if (mainCloseRequestHandlers.get(webContentsId) === handler) {
      mainCloseRequestHandlers.delete(webContentsId)
    }
  }
}

/** Process-scoped chrome IPC so secondary full windows keep working after the main window closes. */
export function ensureAppWindowChromeIpcInstalled(): void {
  if (installed) {
    return
  }
  if (typeof ipcMain?.on !== 'function' || typeof ipcMain?.handle !== 'function') {
    return
  }
  installed = true

  ipcMain.on(
    'ui:sync-window-chrome',
    (event, zoomFactor: number, colors?: TitleBarOverlayColors) => {
      const entry = fullSenderWindow(event)
      if (entry) {
        const validColors = colors && typeof colors === 'object' ? colors : undefined
        syncWindowChrome(entry.window, zoomFactor, validColors)
      }
    }
  )

  ipcMain.on('window:minimize', (event) => {
    fullSenderWindow(event)?.window.minimize()
  })

  ipcMain.on('window:maximize', (event) => {
    const entry = fullSenderWindow(event)
    if (!entry) {
      return
    }
    if (entry.window.isMaximized()) {
      entry.window.unmaximize()
    } else {
      entry.window.maximize()
    }
  })

  ipcMain.on('window:request-close', (event) => {
    const entry = fullSenderWindow(event)
    if (!entry) {
      return
    }
    if (entry.windowKey === MAIN_WINDOW_KEY) {
      const mainHandler = mainCloseRequestHandlers.get(entry.webContentsId)
      if (mainHandler) {
        mainHandler()
        return
      }
    }
    // Secondary full windows close through the ownership close interceptor (1 s draft flush, no prompt).
    entry.window.close()
  })

  ipcMain.on('menu:popup', (event) => {
    const entry = fullSenderWindow(event)
    if (entry) {
      Menu.getApplicationMenu()?.popup({ window: entry.window })
    }
  })

  // A restored or reloaded fullscreen window enters fullscreen before its renderer listens.
  ipcMain.on('browser:tabRequestsReady', (event) => {
    if (fullSenderWindow(event)?.window.isFullScreen()) {
      event.sender.send('window:fullscreen-changed', true)
    }
  })

  ipcMain.on('ui:open-settings', (event) => {
    if (fullSenderWindow(event)) {
      openSettingsHandler?.()
    }
  })

  ipcMain.removeHandler?.('window:isMaximized')
  ipcMain.handle('window:isMaximized', (event): boolean => {
    const entry = fullSenderWindow(event)
    return entry !== null && entry.window.isMaximized()
  })

  ipcMain.removeHandler?.('ui:isAccessibilitySupportEnabled')
  ipcMain.handle('ui:isAccessibilitySupportEnabled', (event): boolean => {
    if (!fullSenderWindow(event)) {
      return false
    }
    const enabled = readAccessibilitySupportEnabled()
    broadcastAccessibilitySupport(enabled)
    return enabled
  })

  if (typeof app?.on === 'function') {
    app.on('accessibility-support-changed', (_event, enabled) => {
      broadcastAccessibilitySupport(Boolean(enabled))
    })
    // macOS AX clients can activate Chromium accessibility lazily without emitting accessibility-support-changed.
    app.on('browser-window-focus', () => {
      broadcastAccessibilitySupport()
    })
    app.on('browser-window-created', () => {
      if (accessibilitySettleTimer !== null) {
        clearTimeout(accessibilitySettleTimer)
      }
      accessibilitySettleTimer = setTimeout(() => {
        accessibilitySettleTimer = null
        broadcastAccessibilitySupport()
      }, ACCESSIBILITY_SETTLE_CHECK_MS)
    })
    app.on('before-quit', () => {
      if (accessibilitySettleTimer !== null) {
        clearTimeout(accessibilitySettleTimer)
        accessibilitySettleTimer = null
      }
    })
  }
}
