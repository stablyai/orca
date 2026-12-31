import type { NotificationDispatchRequest } from '../../shared/notifications/notification-settings-types'
import type { WorkspaceIdentity } from '../../shared/window-ownership/window-claims'
import type { WorkspaceLookupsPart } from '../runtime/workspaces/catalog/workspace-lookups-part'
import { workspaceIdentityFor } from '../runtime/window-ownership/workspace-identity-resolution'
import {
  scopeSharedFolderWorkspaceKey,
  shareIdOfSharedHostId
} from '../../shared/workspace/identity/shared-folder-workspace-id'

export type NotificationWorkspaceLookup = Pick<WorkspaceLookupsPart, 'resolveWorkspaceIdentity'>

export const resolvedNotificationWorkspace = Symbol('resolvedNotificationWorkspace')

export function resolveNotificationWorkspace(
  request:
    | (NotificationDispatchRequest & { [resolvedNotificationWorkspace]?: WorkspaceIdentity })
    | undefined,
  catalog?: NotificationWorkspaceLookup
): WorkspaceIdentity | null {
  if (!request?.worktreeId) {
    return null
  }
  if (request[resolvedNotificationWorkspace]) {
    return request[resolvedNotificationWorkspace]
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
