import { createRequire } from 'node:module'
import { app, ipcMain, Menu, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import type * as WindowsNotifications from '@orca/windows-notifications'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import { windowOfSender, type AppWindowEntry } from './app-window-registry'
import { sendToAllFullWindows } from './app-window-routing'
import { syncWindowChrome } from './main-window/main-window-visual-lifecycle'
import type { TitleBarOverlayColors } from './presentation/window-title-bar-overlay'

const requireFromMain = createRequire(__filename)
let installed = false
let openSettingsHandler: (() => void) | null = null
const mainCloseRequestHandlers = new Map<number, () => void>()

// Chromium 156 may not re-run DiscoverAssistiveTech when a screen reader starts after Grammarly
// already enabled kAXModeComplete; SPI_GETSCREENREADER reflects Narrator/NVDA/JAWS directly.
function isWindowsSystemScreenReaderRunning(): boolean {
  if (process.platform !== 'win32') {
    return false
  }
  try {
    const native: typeof WindowsNotifications = requireFromMain('@orca/windows-notifications')
    return native.isScreenReaderRunning()
  } catch {
    return false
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

  app.on('accessibility-support-changed', () => {
    sendToAllFullWindows('ui:accessibilitySupportChanged')
  })
  ipcMain.removeHandler?.('ui:isAccessibilitySupportEnabled')
  ipcMain.handle(
    'ui:isAccessibilitySupportEnabled',
    (event): boolean =>
      fullSenderWindow(event) !== null &&
      app.getAccessibilitySupportFeatures().includes('webContents')
  )
  ipcMain.removeHandler?.('ui:isScreenReaderAccessibilityActive')
  ipcMain.handle(
    'ui:isScreenReaderAccessibilityActive',
    (event): boolean =>
      fullSenderWindow(event) !== null &&
      (app.getAccessibilitySupportFeatures().includes('screenReader') ||
        isWindowsSystemScreenReaderRunning())
  )
}
