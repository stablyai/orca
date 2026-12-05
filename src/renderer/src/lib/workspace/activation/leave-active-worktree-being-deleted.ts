import { useAppStore } from '@/store/index'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../shared/worktree/types'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { getSidebarSleepingSweepRetainedIds } from '@/components/sidebar/worktree-list/listing/use-sleeping-sweep-retention'
import { listedActiveRow, pickActiveWorktreeSuccessor } from './active-worktree-removal-successor'

/** Move off the active workspace as soon as its deletion is confirmed, so teardown happens out of view. Targets must already be marked deleting so none is picked. Activation can defer to a pending creation (its loader owns the view) or be refused, so selection is cleared if it did not move. */
export function leaveActiveWorktreeBeingDeleted(
  targets: readonly Pick<Worktree, 'id' | 'hostId'>[],
  store = useAppStore
): void {
  const state = store.getState()
  if (state.activeView !== 'terminal' || state.activePendingCreationId !== null) {
    return
  }
  const active = listedActiveRow(state)
  if (
    !active ||
    !targets.some(
      (target) =>
        target.id === active.id &&
        active.ownerHostIds.includes(target.hostId ?? LOCAL_EXECUTION_HOST_ID)
    )
  ) {
    return
  }
  const successor = pickActiveWorktreeSuccessor(state, active, getSidebarSleepingSweepRetainedIds())
  if (successor) {
    activateAndRevealWorktree(successor.id, {
      revealInSidebar: false,
      executionHostId: successor.hostId
    })
  }
  const after = store.getState()
  // Why: a successor with the same id on another host changes only the execution host.
  if (
    after.activeWorktreeId === active.id &&
    after.activeWorkspaceExecutionHostId === state.activeWorkspaceExecutionHostId &&
    after.activePendingCreationId === null
  ) {
    after.setActiveWorktree(null)
  }
}
