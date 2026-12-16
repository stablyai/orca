import { ipcMain, Menu, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import { windowOfSender, type AppWindowEntry } from './app-window-registry'
import { syncWindowChrome } from './main-window/main-window-visual-lifecycle'
import type { TitleBarOverlayColors } from './presentation/window-title-bar-overlay'
import type {
  AppMenuActivation,
  AppMenuSnapshot
} from '../../shared/app-lifecycle/windows/app-menu-snapshot'
import { activateAppMenuItem, snapshotAppMenu } from '../menu/app-menu-snapshot'

let installed = false
let openSettingsHandler: (() => void) | null = null
const mainCloseRequestHandlers = new Map<number, () => void>()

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

  ipcMain.removeHandler?.('menu:get-app-menu')
  ipcMain.handle('menu:get-app-menu', (event): AppMenuSnapshot => {
    const menu = fullSenderWindow(event) ? Menu.getApplicationMenu() : null
    return menu ? snapshotAppMenu(menu) : { generation: 0, items: [] }
  })

  ipcMain.on('menu:activate-app-menu-item', (event, activation: AppMenuActivation) => {
    const entry = fullSenderWindow(event)
    const menu = Menu.getApplicationMenu()
    if (entry && menu) {
      activateAppMenuItem(menu, activation, entry.window)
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
}
