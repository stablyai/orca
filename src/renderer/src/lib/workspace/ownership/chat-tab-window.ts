import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { WindowOwnershipSnapshot } from '#shared/window-ownership/window-claims'
import {
  isCurrentTabWindowWorkspace,
  isTabOwnedByThisWindow,
  isWorkspaceOwnedByThisWindow
} from './window-ownership-client'

/** A popped-out chat's tab window draws its workspace, which another window still owns. */
export function isWorkspaceDrawnByThisWindow(
  workspaceKey: string,
  hostId: ExecutionHostId,
  snapshot?: WindowOwnershipSnapshot
): boolean {
  return (
    isWorkspaceOwnedByThisWindow(workspaceKey, hostId, snapshot) ||
    isCurrentTabWindowWorkspace(workspaceKey, hostId, snapshot)
  )
}

export function isChatTabDrawnByThisWindow(
  workspaceKey: string,
  tabId: string,
  hostId: ExecutionHostId,
  snapshot?: WindowOwnershipSnapshot
): boolean {
  return (
    isWorkspaceDrawnByThisWindow(workspaceKey, hostId, snapshot) &&
    isTabOwnedByThisWindow(workspaceKey, tabId, hostId, snapshot)
  )
}
