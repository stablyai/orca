import {
  BrowserWindow,
  ipcMain,
  Menu,
  webContents,
  type IpcMainEvent,
  type IpcMainInvokeEvent
} from 'electron'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import { windowOfSender, type AppWindowEntry } from './app-window-registry'
import { syncWindowChrome } from './main-window/main-window-visual-lifecycle'
import type { TitleBarOverlayColors } from './presentation/window-title-bar-overlay'
import type { AppMenuItem } from '../../preload/api/window-ui/ui-window-api'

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

function snapshotMenu(menu: Electron.Menu): AppMenuItem[] {
  return (
    menu.items
      .filter((item) => item.visible)
      // Role items (undo, copy…) only expose their shortcut through this untyped Electron method.
      .map((item: Electron.MenuItem & { getDefaultRoleAccelerator?: () => string | undefined }) => {
        const accelerator = item.accelerator ?? item.getDefaultRoleAccelerator?.()
        return {
          type: item.type,
          label: item.label,
          enabled: item.enabled,
          checked: item.checked,
          accelerator: accelerator?.replace(/\b(CommandOrControl|CmdOrCtrl|Control)\b/g, 'Ctrl'),
          submenu: item.submenu && snapshotMenu(item.submenu)
        }
      })
  )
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
  ipcMain.handle('menu:get-app-menu', (event) => {
    const menu = fullSenderWindow(event) ? Menu.getApplicationMenu() : null
    return menu ? snapshotMenu(menu) : []
  })

  // Runs the item as a native click would (roles included). Each step must still carry its expected label,
  // so a rebuilt menu either still has the same item at that position or the stale selection is dropped.
  ipcMain.on('menu:activate-app-menu-item', (event, path: unknown) => {
    const entry = fullSenderWindow(event)
    // macOS keeps the native menu bar; handlers act on the focused window, so only it may activate.
    if (
      !entry ||
      process.platform === 'darwin' ||
      !Array.isArray(path) ||
      BrowserWindow.getFocusedWindow() !== entry.window
    ) {
      return
    }
    let items = Menu.getApplicationMenu()?.items ?? []
    let item: Electron.MenuItem | undefined
    for (const step of path) {
      // Indexes count visible items, like the snapshot; labels alone are ambiguous (same-titled windows).
      item =
        Array.isArray(step) && Number.isInteger(step[0])
          ? items.filter((candidate) => candidate.visible)[step[0]]
          : undefined
      if (!item || item.label !== step[1]) {
        return
      }
      items = item.submenu?.items ?? []
    }
    if (!item || item.submenu || !item.enabled) {
      return
    }
    // Edit roles target the focused WebContents; keep Paste off embedded guest pages.
    if (webContents.getFocusedWebContents() !== entry.window.webContents) {
      entry.window.webContents.focus()
    }
    // No renderer-chosen modifiers: they select exceptional variants (prerelease update checks).
    item.click({ triggeredByAccelerator: false }, entry.window, entry.window.webContents)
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
