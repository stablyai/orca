import type { WorkspaceSpaceWorktree } from '../../../../../../shared/workspace-disk-space/workspace-space-types'
import { getWorkspaceSpaceWorktreeIdentity } from './workspace-space-delete-selection'
import type { WorkspaceSpaceDeleteState } from './workspace-space-manager-state-types'

/** Resolve a delete state without leaking another host's same-id row. */
export function getWorkspaceSpaceDeleteState(
  worktree: Pick<WorkspaceSpaceWorktree, 'worktreeId' | 'executionHostId'>,
  deleteStateByWorktreeId: Readonly<Record<string, WorkspaceSpaceDeleteState | undefined>>,
  hasSameIdSibling: boolean
): WorkspaceSpaceDeleteState | undefined {
  const qualifiedState = deleteStateByWorktreeId[getWorkspaceSpaceWorktreeIdentity(worktree)]
  if (qualifiedState) {
    return qualifiedState
  }
  const legacyState = deleteStateByWorktreeId[worktree.worktreeId]
  if (!hasSameIdSibling || !legacyState) {
    return legacyState
  }
  return legacyState.executionHostId !== undefined &&
    legacyState.executionHostId === worktree.executionHostId
    ? legacyState
    : undefined
}
