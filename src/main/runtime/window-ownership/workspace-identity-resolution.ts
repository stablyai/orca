import {
  getConnectionExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeHostPart,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../shared/workspace/identity/workspace-scope'
import { getExecutionHostIdFromWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'

export type WorkspaceIdentityHostHint = {
  executionHostId?: ExecutionHostId | null
  executionHost?: string | null
  connectionId?: string | null
}

function resolveHostHint(
  hostHint?: ExecutionHostId | WorkspaceIdentityHostHint | null
): ExecutionHostId | undefined {
  if (!hostHint) {
    return undefined
  }
  if (typeof hostHint === 'string') {
    return hostHint
  }
  if (hostHint.executionHostId) {
    return hostHint.executionHostId
  }
  if (typeof hostHint.executionHost === 'string') {
    const parsed = parseExecutionHostId(hostHint.executionHost)?.id
    if (parsed) {
      return parsed
    }
  }
  const normalizedConnection = normalizeHostPart(hostHint.connectionId)
  if (normalizedConnection) {
    return getConnectionExecutionHostId(normalizedConnection)
  }
  return undefined
}

/** Single main-process builder for WorkspaceIdentity; normalizes keys and honors explicit hints, embedded host, runtime lookup, then local. */
export function workspaceIdentityFor(
  workspaceKey: string,
  hostHint?: ExecutionHostId | WorkspaceIdentityHostHint | null,
  fallbackHostId?: () => ExecutionHostId | null | undefined
): WorkspaceIdentity {
  const hostId =
    resolveHostHint(hostHint) ??
    getExecutionHostIdFromWorktreeHostIdentity(workspaceKey) ??
    fallbackHostId?.() ??
    LOCAL_EXECUTION_HOST_ID
  return workspaceIdentityOf(hostId, normalizeWorkspaceSessionKeyToWorkspaceId(workspaceKey))
}
