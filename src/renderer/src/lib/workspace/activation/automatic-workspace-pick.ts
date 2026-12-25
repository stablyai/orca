import { getDeleteStateForWorktreeHost } from '@/components/sidebar/workspace-actions/deletion/worktree-delete-state-host-match'
import { isWorkspacePausedForMove } from '@/lib/workspace/sleep/move-paused-workspaces'
import type { AppState } from '@/store/types'
import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'
import type { Worktree } from '../../../../../shared/worktree/types'

/** Whether Orca may select this workspace by itself, which can start a terminal in it: it is listed, not on its way out, and not paused for a move. */
export function mayBePickedAutomatically(
  state: Pick<AppState, 'deleteStateByWorktreeId'>,
  worktree: Worktree
): boolean {
  return (
    !worktree.unverified &&
    !isWorkspacePausedForMove(worktree.id) &&
    !isWorktreeRetiredByRemoval(worktree) &&
    !getDeleteStateForWorktreeHost(worktree, state.deleteStateByWorktreeId)?.isDeleting
  )
}
