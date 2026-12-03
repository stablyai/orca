import {
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeHostPart,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import {
  isWorktreeHostIdentity,
  parseWorktreeHostIdentity
} from '../../../shared/worktree/host-qualified-identity'

export function workspaceIdentityFor(
  workspaceKey: string,
  hostId?: ExecutionHostId | null
): WorkspaceIdentity {
  if (isWorktreeHostIdentity(workspaceKey)) {
    const parsed = parseWorktreeHostIdentity(workspaceKey)
    if (parsed) {
      return parsed
    }
  }
  return workspaceIdentityOf(hostId ?? LOCAL_EXECUTION_HOST_ID, workspaceKey)
}

export function workspaceIdentityFromConnection(
  worktreeId: string,
  connectionId?: string | null
): WorkspaceIdentity {
  if (isWorktreeHostIdentity(worktreeId)) {
    const parsed = parseWorktreeHostIdentity(worktreeId)
    if (parsed) {
      return parsed
    }
  }
  return workspaceIdentityOf(
    getConnectionExecutionHostId(normalizeHostPart(connectionId)),
    worktreeId
  )
}
