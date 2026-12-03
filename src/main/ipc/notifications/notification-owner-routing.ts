import { BrowserWindow, type WebContents } from 'electron'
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

export type NotificationWorkspaceRuntime = Pick<OrcaRuntimeService, 'resolveWorkspaceIdentity'>

export function resolveNotificationWorkspace(
  request: NotificationDispatchRequest | undefined,
  runtime?: NotificationWorkspaceRuntime
): WorkspaceIdentity | null {
  if (!request?.worktreeId) {
    return null
  }
  const hint = {
    executionHostId: request.workspaceExecutionHostId,
    executionHost: request.executionHost
  }
  return runtime
    ? runtime.resolveWorkspaceIdentity(request.worktreeId, hint)
    : workspaceIdentityFor(request.worktreeId, hint)
}

export function findNotificationTargetWindow(
  request: NotificationDispatchRequest | undefined,
  runtime?: NotificationWorkspaceRuntime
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
  runtime?: NotificationWorkspaceRuntime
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
