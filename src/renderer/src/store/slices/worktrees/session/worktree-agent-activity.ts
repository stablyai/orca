import type { AppState } from '../../../types'
import { RECENT_STAMP_THROTTLE_MS } from '../../../../../../shared/sidebar-list/sorting/sort-stamps'
import { isFloatingWorkspaceId } from '../../../../../../shared/workspace/identity/floating-workspace-worktree'
import { findKnownWorktreeById } from '../listing/detected-worktree-meta'
import { selectActivityStampsFor, selectWorkspaceLastActivityAt } from './workspace-activity-stamps'

/** Stamp Recent for agent work done `at`. Throttled like the host's sort stamps, so a busy worker costs at
 *  most one store write and persist per window, and work the row already counts is dropped. */
export function noteWorktreeAgentActivity(
  state: AppState,
  worktreeId: string,
  at = Date.now()
): void {
  // The floating workspace's row is synthetic: its stamp would never land, so every turn would persist.
  if (isFloatingWorkspaceId(worktreeId)) {
    return
  }
  const row = findKnownWorktreeById(state, worktreeId)
  if (
    !row ||
    at - selectWorkspaceLastActivityAt(selectActivityStampsFor(state, row.id), row) <
      RECENT_STAMP_THROTTLE_MS
  ) {
    return
  }
  state.bumpWorktreeActivity(worktreeId, at)
}
