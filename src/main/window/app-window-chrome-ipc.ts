import {
  BrowserWindow,
  ipcMain,
  Menu,
  webContents,
  type IpcMainEvent,
  type IpcMainInvokeEvent
} from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import { windowOfSender, type AppWindowEntry } from './app-window-registry'
import { syncWindowChrome } from './main-window/main-window-visual-lifecycle'
import type { TitleBarOverlayColors } from './presentation/window-title-bar-overlay'
import type { AppMenuItem } from '../../preload/api/window-ui/ui-window-api'

const AppMenuClickSchema = lazyZodSchema(() =>
  z.object({
    path: z.array(
      z.object({
        index: z.number().int().nonnegative(),
        label: z.string(),
        id: z.string().optional()
      })
    ),
    ctrlKey: z.boolean(),
    shiftKey: z.boolean()
  })
)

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
          id: item.id,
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

  // Runs the item as a native click would, roles included. A menu rebuilt meanwhile must still hold the
  // same item there: ids tell same-titled windows apart, labels the items without one.
  ipcMain.on('menu:activate-app-menu-item', (event, value: unknown) => {
    const entry = fullSenderWindow(event)
    const click = AppMenuClickSchema.safeParse(value)
    // macOS keeps the native menu bar; handlers act on the focused window, so only it may activate.
    if (
      !entry ||
      !click.success ||
      process.platform === 'darwin' ||
      BrowserWindow.getFocusedWindow() !== entry.window
    ) {
      return
    }
    const { path, ctrlKey, shiftKey } = click.data
    let items = Menu.getApplicationMenu()?.items ?? []
    let item: Electron.MenuItem | undefined
    for (const step of path) {
      item = items.filter((candidate) => candidate.visible)[step.index]
      if (!item || item.label !== step.label || item.id !== step.id) {
        return
      }
      items = item.submenu?.items ?? []
    }
    if (!item || item.submenu || !item.enabled) {
      return
    }
    // The renderer refocused the pane first, so a focused browser page is the target, as in a native menu.
    item.click(
      { triggeredByAccelerator: false, ctrlKey, shiftKey },
      entry.window,
      webContents.getFocusedWebContents() ?? entry.window.webContents
    )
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
