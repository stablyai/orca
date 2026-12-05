import { Menu } from 'electron'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowWorkspaceRef
} from '../../shared/window-ownership/window-claims'
import type {
  ClaimOptions,
  ClaimResult,
  ClaimTarget,
  OwnershipMoveFailedNotice
} from '../../shared/window-ownership/window-ownership-contracts'
import { translateMain } from '../i18n/main-i18n'
import { labeledAppMenuRole } from './labeled-app-menu-role'

export const WINDOW_MENU_MOVE_WORKSPACE_ID = 'window.moveWorkspaceToNewWindow'
export const WINDOW_MENU_MOVE_TAB_ID = 'window.moveTabToNewWindow'
export const WINDOW_MENU_MOVE_BACK_ID = 'window.moveBackToMainWindow'
export const WINDOW_MENU_REOPEN_CLOSED_ID = 'window.reopenClosedWindow'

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
  readonly canMoveWorkspaceToNewWindow: boolean
  readonly onMoveWorkspaceToNewWindow: () => void
  readonly canMoveTabToNewWindow: boolean
  readonly onMoveTabToNewWindow: () => void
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
      {
        id: WINDOW_MENU_REOPEN_CLOSED_ID,
        label: translateMain('menu.reopenClosedWindow', 'Reopen Closed Window'),
        enabled: state.canReopenClosedWindow,
        click: () => state.onReopenClosedWindow()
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

  return { label, submenu }
}

/** Update focus checkmarks and action enablement in place without rebuilding the full application menu. */
export function syncAppWindowMenuFocusState(params: {
  readonly focusedWindowKey: string | null
  readonly allWindowKeys: readonly string[]
  readonly canMoveWorkspaceToNewWindow: boolean
  readonly canMoveTabToNewWindow: boolean
  readonly canMoveBackToMainWindow: boolean
}): void {
  const menu = Menu.getApplicationMenu()
  if (!menu) {
    return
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

/** Whether "Move Workspace to New Window" can pop out the focused window's active workspace. */
export function canMoveWorkspaceToNewWindowFromFocused(params: {
  readonly ownership:
    | {
        activeWorkspaceOf(windowKey: string): WindowWorkspaceRef | null
        claimsSnapshot(): {
          readonly claims: readonly {
            readonly windowKey: string
            readonly claims: readonly WindowClaim[]
          }[]
        }
      }
    | undefined
  readonly focusedWindowKey: string | null
  readonly focusedWindowKind: string | null
}): boolean {
  const { ownership, focusedWindowKey, focusedWindowKind } = params
  if (!ownership || !focusedWindowKey || focusedWindowKind === 'workspace') {
    return false
  }
  if (focusedWindowKind !== 'bot') {
    return true
  }
  const active = ownership.activeWorkspaceOf(focusedWindowKey)
  if (!active) {
    return false
  }
  const primary = ownership
    .claimsSnapshot()
    .claims.find((entry) => entry.windowKey === focusedWindowKey)?.claims[0]
  return !(
    primary?.kind === 'bot' &&
    primary.hostId === active.hostId &&
    primary.homeWorkspaceKey === active.workspaceKey
  )
}

/** Execute "Move Workspace to New Window" and surface refusal feedback instead of silently doing nothing. */
export async function executeMoveWorkspaceToNewWindowFromMenu(params: {
  readonly ownership:
    | {
        activeWorkspaceOf(windowKey: string): WindowWorkspaceRef | null
        claim(item: WindowClaim, target: ClaimTarget, opts: ClaimOptions): Promise<ClaimResult>
      }
    | undefined
  readonly focusedWindowKey: string | null
  readonly focusedWindowKind: string | null
  readonly sendMoveFailed: (notice: OwnershipMoveFailedNotice) => void
}): Promise<boolean> {
  const { ownership, focusedWindowKey, focusedWindowKind, sendMoveFailed } = params
  if (!ownership || !focusedWindowKey || focusedWindowKind === 'workspace') {
    return false
  }
  const activeWorkspace = ownership.activeWorkspaceOf(focusedWindowKey)
  if (!activeWorkspace) {
    sendMoveFailed({ workspaces: [], targetWindowKey: '', reason: 'no_active_workspace' })
    return false
  }
  const result = await ownership.claim(
    {
      kind: 'workspace',
      hostId: activeWorkspace.hostId,
      workspaceKey: activeWorkspace.workspaceKey
    },
    'new-window',
    { cause: 'user', select: true }
  )
  // commit_failed already emits ownership:moveFailed inside the commit rollback.
  if (!result.ok && result.code !== 'commit_failed') {
    sendMoveFailed({
      workspaces: [workspaceIdentityOf(activeWorkspace.hostId, activeWorkspace.workspaceKey)],
      targetWindowKey: '',
      reason: result.code
    })
  }
  return result.ok
}
