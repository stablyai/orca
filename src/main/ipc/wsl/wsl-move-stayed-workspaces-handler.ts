/** Tells the windows what of a workspace that stayed at a move its host doesn't show yet. */
import type { WebContents } from 'electron'
import {
  WSL_MOVE_STAYED_WORKSPACES_CHANNEL,
  type WslMoveStayedWorkspace
} from '#shared/wsl-move/wsl-move-stayed-workspace'
import type { WslMoveRegistrar, WslMoveWindows } from './wsl-move-windows'

export const WSL_MOVE_LIST_STAYED_WORKSPACES_CHANNEL = 'wslMove:listStayedWorkspaces'

const noted = new Map<string, WslMoveStayedWorkspace>()

export function noteWslMoveStayedWorkspace(
  windows: WslMoveWindows,
  workspace: WslMoveStayedWorkspace
): void {
  const { environmentId, worktreeId, distro: _distro, ...kept } = workspace
  const key = JSON.stringify([environmentId, worktreeId])
  const before = noted.get(key)
  if (Object.keys(kept).length > 0) {
    noted.set(key, workspace)
  } else {
    noted.delete(key)
  }
  if (JSON.stringify(before) !== JSON.stringify(noted.get(key))) {
    windows.sendToAllFullWindows(WSL_MOVE_STAYED_WORKSPACES_CHANNEL, [...noted.values()])
  }
}

export function registerWslMoveStayedWorkspacesHandler(
  registrar: WslMoveRegistrar,
  windows: WslMoveWindows
): void {
  registrar.removeHandler(WSL_MOVE_LIST_STAYED_WORKSPACES_CHANNEL)
  registrar.handle(
    WSL_MOVE_LIST_STAYED_WORKSPACES_CHANNEL,
    (event: { sender?: Pick<WebContents, 'id'> }): WslMoveStayedWorkspace[] =>
      windows.fullAppWindows().some(({ window }) => window.webContents.id === event.sender?.id)
        ? [...noted.values()]
        : []
  )
}
