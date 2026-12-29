import { BrowserWindow, type WebContents } from 'electron'
import type { NotificationDispatchRequest } from '../../../shared/notifications/notification-settings-types'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { WorkspaceLookupsPart } from '../../runtime/workspaces/catalog/workspace-lookups-part'
import { workspaceIdentityFor } from '../../runtime/window-ownership/workspace-identity-resolution'
import {
  appWindowByKey,
  focusedFullWindow,
  hasFullTrustWindow,
  windowOfSender
} from '../../window/app-window-registry'
import { ownerOfTab } from '../../window/app-window-routing'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import {
  scopeSharedFolderWorkspaceKey,
  shareIdOfSharedHostId
} from '../../../shared/workspace/identity/shared-folder-workspace-id'

export type NotificationWorkspaceLookup = Pick<WorkspaceLookupsPart, 'resolveWorkspaceIdentity'>

export function resolveNotificationWorkspace(
  request: NotificationDispatchRequest | undefined,
  catalog?: NotificationWorkspaceLookup
): WorkspaceIdentity | null {
  if (!request?.worktreeId) {
    return null
  }
  const shareId = shareIdOfSharedHostId(request.workspaceExecutionHostId ?? request.executionHost)
  const worktreeId = shareId
    ? scopeSharedFolderWorkspaceKey(shareId, request.worktreeId)
    : request.worktreeId
  const hint = {
    executionHostId: request.workspaceExecutionHostId,
    executionHost: request.executionHost
  }
  return catalog
    ? catalog.resolveWorkspaceIdentity(worktreeId, hint)
    : workspaceIdentityFor(worktreeId, hint)
}

export function findNotificationTargetWindow(
  request: NotificationDispatchRequest | undefined,
  catalog?: NotificationWorkspaceLookup
): BrowserWindow | null {
  const ws = resolveNotificationWorkspace(request, catalog)
  if (ws) {
    const tabId = request?.paneKey ? parsePaneKey(request.paneKey)?.tabId : undefined
    const owner = appWindowByKey(ownerOfTab(ws, tabId))
    if (owner) {
      return owner.window
    }
    return hasFullTrustWindow()
      ? null
      : (BrowserWindow.getAllWindows().find((window) => !window.isDestroyed()) ?? null)
  }
  return (
    focusedFullWindow()?.window ??
    BrowserWindow.getAllWindows().find((window) => !window.isDestroyed()) ??
    null
  )
}

/** Honour `isActiveWorktree` only when the sender window actually owns that workspace. */
export function scopeNotificationRequestToOwner(
  sender: Pick<WebContents, 'id' | 'isDestroyed'>,
  request: NotificationDispatchRequest,
  catalog?: NotificationWorkspaceLookup
): NotificationDispatchRequest {
  if (!request.isActiveWorktree) {
    return request
  }
  const ws = resolveNotificationWorkspace(request, catalog)
  if (!ws) {
    return request
  }
  const senderWindow = windowOfSender(sender)
  // In a split workspace the active-tab check belongs to the window drawing the notified pane.
  const tabId = request.paneKey ? parsePaneKey(request.paneKey)?.tabId : undefined
  const senderOwnsWorkspace = senderWindow
    ? senderWindow.windowKey === ownerOfTab(ws, tabId)
    : !hasFullTrustWindow()
  return senderOwnsWorkspace ? request : { ...request, isActiveWorktree: false }
}
