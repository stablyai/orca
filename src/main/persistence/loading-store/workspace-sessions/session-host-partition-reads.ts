import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import {
  normalizeWorkspaceSessionPartitionId,
  type WorkspaceSessionPartitionId
} from '../../../../shared/workspace-session/teammate-homes-session-partition'

export { withRequiredWorkspaceSessionMaps } from './workspace-session-required-maps'

type WorkspaceSessionHostReader = {
  getWorkspaceSession(hostId?: string | null): PersistedState['workspaceSession']
}

export function resolveHostId(hostId?: string | null): WorkspaceSessionPartitionId {
  return normalizeWorkspaceSessionPartitionId(hostId) ?? LOCAL_EXECUTION_HOST_ID
}

export function partitionOwnsWorktreeTabs(
  owner: WorkspaceSessionHostReader,
  worktreeId: string,
  hostId: WorkspaceSessionPartitionId
): boolean {
  return owner.getWorkspaceSession(hostId).tabsByWorktree?.[worktreeId] !== undefined
}
