import { translateMain } from '../i18n/main-i18n'
import { labeledAppMenuRole } from './labeled-app-menu-role'

export type AppWindowMenuItemState = {
  readonly windowKey: string
  readonly label: string
  readonly checked: boolean
  readonly onFocus: () => void
}

export type AppWindowMenuState = {
  readonly canMoveWorkspaceToNewWindow: boolean
  readonly onMoveWorkspaceToNewWindow: () => void
  readonly canMoveBackToMainWindow: boolean
  readonly onMoveBackToMainWindow: () => void
  readonly canReopenClosedWindow: boolean
  readonly onReopenClosedWindow: () => void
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
      {
        label: translateMain('menu.moveWorkspaceToNewWindow', 'Move Workspace to New Window'),
        enabled: state.canMoveWorkspaceToNewWindow,
        click: () => state.onMoveWorkspaceToNewWindow()
      },
      {
        label: translateMain('menu.moveBackToMainWindow', 'Move Back to Main Window'),
        enabled: state.canMoveBackToMainWindow,
        click: () => state.onMoveBackToMainWindow()
      },
      {
        label: translateMain('menu.reopenClosedWindow', 'Reopen Closed Window'),
        enabled: state.canReopenClosedWindow,
        click: () => state.onReopenClosedWindow()
      },
      { type: 'separator' },
      {
        label: translateMain('menu.mainWindow', 'Main Window'),
        type: 'checkbox',
        checked: state.mainWindowFocused,
        click: () => state.onFocusMainWindow()
      }
    )

    for (const item of state.secondaryWindows) {
      submenu.push({
        label: item.label,
        type: 'checkbox',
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

  return { label, submenu }
}
