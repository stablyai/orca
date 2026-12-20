import { Menu } from 'electron'
import { MAIN_WINDOW_KEY } from '../../shared/window-ownership/window-claims'
import { translateMain } from '../i18n/main-i18n'
import { labeledAppMenuRole } from './labeled-app-menu-role'

export {
  canMoveWorkspaceToNewWindowFromFocused,
  executeMoveWorkspaceToNewWindowFromMenu,
  resolveLocalBotForWorkspaceRef
} from './app-menu-move-workspace'

export const WINDOW_MENU_OPEN_BOT_VIEW_ID = 'window.openBotInNewWindow'
export const WINDOW_MENU_MOVE_WORKSPACE_ID = 'window.moveWorkspaceToNewWindow'
export const WINDOW_MENU_MOVE_TAB_ID = 'window.moveTabToNewWindow'
export const WINDOW_MENU_MOVE_BACK_ID = 'window.moveBackToMainWindow'

export function windowMenuEntryId(windowKey: string): string {
  return `window.entry.${windowKey}`
}

export type AppWindowMenuItemState = {
  readonly windowKey: string
  readonly label: string
  readonly checked: boolean
  readonly onFocus: () => void
}

export type AppWindowMenuState = {
  readonly canOpenBotInNewWindow?: boolean
  readonly onOpenBotInNewWindow?: () => void
  readonly canMoveWorkspaceToNewWindow: boolean
  readonly onMoveWorkspaceToNewWindow: () => void
  readonly canMoveTabToNewWindow: boolean
  readonly onMoveTabToNewWindow: () => void
  readonly canMoveBackToMainWindow: boolean
  readonly onMoveBackToMainWindow: () => void
  readonly mainWindowFocused: boolean
  readonly onFocusMainWindow: () => void
  readonly secondaryWindows: readonly AppWindowMenuItemState[]
}

export function createAppWindowMenu(
  label: string,
  isMac: boolean,
  state?: AppWindowMenuState
): Electron.MenuItemConstructorOptions {
  const submenu: Electron.MenuItemConstructorOptions[] = [
    {
      ...labeledAppMenuRole('minimize', 'menu.minimize', 'Minimize'),
      // Why: Electron's minimize role otherwise steals Ctrl+M from terminal apps.
      ...(isMac ? {} : { accelerator: '', registerAccelerator: false })
    },
    labeledAppMenuRole('zoom', 'menu.zoom', 'Zoom')
  ]

  if (state) {
    submenu.push(
      { type: 'separator' },
      ...(state.onOpenBotInNewWindow
        ? [
            {
              id: WINDOW_MENU_OPEN_BOT_VIEW_ID,
              label: translateMain('menu.openBotInNewWindow', 'Open Bot in New Window'),
              enabled: state.canOpenBotInNewWindow === true,
              click: () => state.onOpenBotInNewWindow?.()
            }
          ]
        : []),
      {
        id: WINDOW_MENU_MOVE_WORKSPACE_ID,
        label: translateMain('menu.moveWorkspaceToNewWindow', 'Move Workspace to New Window'),
        enabled: state.canMoveWorkspaceToNewWindow,
        click: () => state.onMoveWorkspaceToNewWindow()
      },
      {
        id: WINDOW_MENU_MOVE_TAB_ID,
        label: translateMain('menu.moveTabToNewWindow', 'Move Tab to New Window'),
        enabled: state.canMoveTabToNewWindow,
        click: () => state.onMoveTabToNewWindow()
      },
      {
        id: WINDOW_MENU_MOVE_BACK_ID,
        label: translateMain('menu.moveBackToMainWindow', 'Move Back to Main Window'),
        enabled: state.canMoveBackToMainWindow,
        click: () => state.onMoveBackToMainWindow()
      },
      { type: 'separator' },
      {
        id: windowMenuEntryId(MAIN_WINDOW_KEY),
        label: translateMain('menu.mainWindow', 'Main Window'),
        type: 'radio',
        checked: state.mainWindowFocused,
        click: () => state.onFocusMainWindow()
      }
    )

    for (const item of state.secondaryWindows) {
      submenu.push({
        id: windowMenuEntryId(item.windowKey),
        label: item.label,
        type: 'radio',
        checked: item.checked,
        click: () => item.onFocus()
      })
    }
  }

  if (isMac) {
    submenu.push(
      { type: 'separator' },
      labeledAppMenuRole('front', 'menu.bringAllToFront', 'Bring All to Front')
    )
  }

  return {
    label,
    // Why: AppKit only adds the window list and tiling items to the menu registered as NSApp.windowsMenu.
    ...(isMac ? { role: 'window' as const } : {}),
    submenu
  }
}

/** Update focus checkmarks and action enablement in place without rebuilding the full application menu. */
export function syncAppWindowMenuFocusState(params: {
  readonly focusedWindowKey: string | null
  readonly allWindowKeys: readonly string[]
  readonly canOpenBotInNewWindow?: boolean
  readonly canMoveWorkspaceToNewWindow: boolean
  readonly canMoveTabToNewWindow: boolean
  readonly canMoveBackToMainWindow: boolean
}): void {
  const menu = Menu.getApplicationMenu()
  if (!menu) {
    return
  }
  const openBotViewItem = menu.getMenuItemById(WINDOW_MENU_OPEN_BOT_VIEW_ID)
  if (openBotViewItem && params.canOpenBotInNewWindow !== undefined) {
    openBotViewItem.enabled = params.canOpenBotInNewWindow
  }
  const moveWorkspaceItem = menu.getMenuItemById(WINDOW_MENU_MOVE_WORKSPACE_ID)
  if (moveWorkspaceItem) {
    moveWorkspaceItem.enabled = params.canMoveWorkspaceToNewWindow
  }
  const moveTabItem = menu.getMenuItemById(WINDOW_MENU_MOVE_TAB_ID)
  if (moveTabItem) {
    moveTabItem.enabled = params.canMoveTabToNewWindow
  }
  const moveBackItem = menu.getMenuItemById(WINDOW_MENU_MOVE_BACK_ID)
  if (moveBackItem) {
    moveBackItem.enabled = params.canMoveBackToMainWindow
  }
  if (params.focusedWindowKey !== null) {
    const focusedItem = menu.getMenuItemById(windowMenuEntryId(params.focusedWindowKey))
    if (focusedItem) {
      focusedItem.checked = true
      return
    }
  }
  for (const key of params.allWindowKeys) {
    const item = menu.getMenuItemById(windowMenuEntryId(key))
    if (item && item.checked) {
      item.checked = false
    }
  }
}
