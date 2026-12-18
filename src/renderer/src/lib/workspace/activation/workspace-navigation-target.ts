import { getDeleteStateForWorktreeHost } from '@/components/sidebar/workspace-actions/deletion/worktree-delete-state-host-match'
import type { AppState } from '@/store/types'
import { selectWorkspaceByHostTarget } from '@/store/workspaces/selection/workspace-host-target'
import { hostWorktreeTarget } from '../../../../../shared/worktree/host-qualified-identity'
import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export function canActivateWorktree(
  state: Partial<Pick<AppState, 'deleteStateByWorktreeId'>>,
  row: Pick<Worktree, 'id' | 'hostId' | 'removing' | 'removalRecorded'>
): boolean {
  return (
    !isWorktreeRetiredByRemoval(row) &&
    !getDeleteStateForWorktreeHost(row, state.deleteStateByWorktreeId ?? {})?.isDeleting
  )
}

// Pin the destination's host when the user acts. Recheck the live catalog on commit and recovery.
export function workspaceNavigationTarget(
  get: () => AppState,
  worktreeId: string,
  executionHostId: ExecutionHostId = get().getKnownWorktreeById(worktreeId)?.hostId ?? 'local'
) {
  const target = hostWorktreeTarget({ id: worktreeId, hostId: executionHostId })
  return {
    worktreeId,
    executionHostId,
    isLive: () => {
      const state = get()
      const row = selectWorkspaceByHostTarget(state, target)
      return !!row && canActivateWorktree(state, row)
    }
  }
}
