import { BrowserWindow, type WebContents } from 'electron'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { NotificationDispatchRequest } from '../../../shared/notifications/notification-settings-types'
import type { WorkspaceIdentity } from '../../../shared/window-ownership/window-claims'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { workspaceIdentityFor } from '../../runtime/window-ownership/workspace-identity-resolution'
import {
  focusedFullWindow,
  hasFullTrustWindow,
  windowOfSender
} from '../../window/app-window-registry'
import { ownerOf, ownerWindow } from '../../window/app-window-routing'

export function resolveNotificationWorkspace(
  request: NotificationDispatchRequest | undefined,
  runtime?: Pick<OrcaRuntimeService, 'resolveWorkspaceHostId'>
): WorkspaceIdentity | null {
  if (!request?.worktreeId) {
    return null
  }
  const hostId =
    request.workspaceExecutionHostId ??
    (typeof request.executionHost === 'string'
      ? parseExecutionHostId(request.executionHost)?.id
      : undefined) ??
    runtime?.resolveWorkspaceHostId(request.worktreeId) ??
    LOCAL_EXECUTION_HOST_ID
  return workspaceIdentityFor(request.worktreeId, hostId)
}

export function findNotificationTargetWindow(
  request: NotificationDispatchRequest | undefined,
  runtime?: Pick<OrcaRuntimeService, 'resolveWorkspaceHostId'>
): BrowserWindow | null {
  const ws = resolveNotificationWorkspace(request, runtime)
  if (ws) {
    const owner = ownerWindow(ws)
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
  runtime?: Pick<OrcaRuntimeService, 'resolveWorkspaceHostId'>
): NotificationDispatchRequest {
  if (!request.isActiveWorktree) {
    return request
  }
  const ws = resolveNotificationWorkspace(request, runtime)
  if (!ws) {
    return request
  }
  const senderWindow = windowOfSender(sender)
  const senderOwnsWorkspace = senderWindow
    ? senderWindow.windowKey === ownerOf(ws)
    : !hasFullTrustWindow()
  return senderOwnsWorkspace ? request : { ...request, isActiveWorktree: false }
}
