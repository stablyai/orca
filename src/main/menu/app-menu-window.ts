import { Menu } from 'electron'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaim,
  type WindowWorkspaceRef
} from '../../shared/window-ownership/window-claims'
import { parseWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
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

/** Resolve a local bot owning `ref`, if any, for Window menu pop-out. */
export function resolveLocalBotForWorkspaceRef(
  bots: readonly { readonly id: string; readonly folderWorkspaceId: string }[] | undefined,
  ref: WindowWorkspaceRef,
  folderWorkspaceKeyOf: (id: string) => string
): { readonly botId: string } | null {
  const bot = bots?.find(
    (entry) => folderWorkspaceKeyOf(entry.folderWorkspaceId) === ref.workspaceKey
  )
  return bot ? { botId: bot.id } : null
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
  if (!ownership || !focusedWindowKey) {
    return false
  }
  if (focusedWindowKind !== 'bot' && focusedWindowKind !== 'workspace') {
    return true
  }
  const active = ownership.activeWorkspaceOf(focusedWindowKey)
  if (!active) {
    return false
  }
  const primary = ownership
    .claimsSnapshot()
    .claims.find((entry) => entry.windowKey === focusedWindowKey)?.claims[0]
  if (
    primary?.kind === 'bot' &&
    primary.hostId === active.hostId &&
    primary.homeWorkspaceKey === active.workspaceKey
  ) {
    return false
  }
  return !(
    primary?.kind === 'workspace' &&
    primary.hostId === active.hostId &&
    primary.workspaceKey === active.workspaceKey
  )
}
/** Execute "Move Workspace to New Window" and surface refusal feedback instead of silently doing nothing. */
export async function executeMoveWorkspaceToNewWindowFromMenu(params: {
  readonly ownership:
    | {
        activeWorkspaceOf(windowKey: string): WindowWorkspaceRef | null
        claim(item: WindowClaim, target: ClaimTarget, opts: ClaimOptions): Promise<ClaimResult>
        claimsSnapshot?(): {
          readonly claims: readonly {
            readonly windowKey: string
            readonly claims: readonly WindowClaim[]
          }[]
        }
      }
    | undefined
  readonly focusedWindowKey: string | null
  readonly focusedWindowKind: string | null
  readonly resolveBotForWorkspace?: (ref: WindowWorkspaceRef) => { readonly botId: string } | null
  readonly onRemoteFolderWorkspace?: (ref: WindowWorkspaceRef) => void
  readonly sendMoveFailed: (notice: OwnershipMoveFailedNotice) => void
}): Promise<boolean> {
  const {
    ownership,
    focusedWindowKey,
    resolveBotForWorkspace,
    onRemoteFolderWorkspace,
    sendMoveFailed
  } = params
  if (!ownership || !focusedWindowKey) {
    return false
  }
  const activeWorkspace = ownership.activeWorkspaceOf(focusedWindowKey)
  if (!activeWorkspace) {
    sendMoveFailed({ workspaces: [], targetWindowKey: '', reason: 'no_active_workspace' })
    return false
  }
  const primaryClaim = ownership
    .claimsSnapshot?.()
    .claims.find((entry) => entry.windowKey === focusedWindowKey)?.claims[0]
  if (
    (primaryClaim?.kind === 'bot' &&
      primaryClaim.hostId === activeWorkspace.hostId &&
      primaryClaim.homeWorkspaceKey === activeWorkspace.workspaceKey) ||
    (primaryClaim?.kind === 'workspace' &&
      primaryClaim.hostId === activeWorkspace.hostId &&
      primaryClaim.workspaceKey === activeWorkspace.workspaceKey)
  ) {
    // Already viewing this window's own primary workspace.
    return false
  }
  // Main does not hold paired-host bot folder IDs; let the focused renderer classify remote folder homes.
  if (
    activeWorkspace.hostId !== LOCAL_EXECUTION_HOST_ID &&
    parseWorkspaceKey(activeWorkspace.workspaceKey)?.type === 'folder' &&
    onRemoteFolderWorkspace
  ) {
    onRemoteFolderWorkspace(activeWorkspace)
    return true
  }
  const botMatch = resolveBotForWorkspace?.(activeWorkspace) ?? null
  const claim: WindowClaim = botMatch
    ? {
        kind: 'bot',
        hostId: activeWorkspace.hostId,
        homeWorkspaceKey: activeWorkspace.workspaceKey,
        botId: botMatch.botId
      }
    : {
        kind: 'workspace',
        hostId: activeWorkspace.hostId,
        workspaceKey: activeWorkspace.workspaceKey
      }
  const result = await ownership.claim(claim, 'new-window', { cause: 'user', select: true })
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
