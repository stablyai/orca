import type { AppState } from '../../../types'
import { RECENT_STAMP_THROTTLE_MS } from '../../../../../../shared/sidebar-list/sorting/sort-stamps'
import { isFloatingWorkspaceId } from '../../../../../../shared/workspace/identity/floating-workspace-worktree'
import { findKnownWorktreeById } from '../listing/detected-worktree-meta'
import { selectActivityStampsFor, selectWorkspaceLastActivityAt } from './workspace-activity-stamps'

// PTY activity on the active row stamps it without reordering. Throttle its agent turns separately.
const activeTurn = new WeakMap<AppState['bumpWorktreeActivity'], { id: string; at: number }>()

/** Stamp Recent for agent work with no PTY and no unread raise (a chat worker's finish). Throttled like the
 *  host's sort stamps, so a busy worker costs at most one store write and persist per window. */
export function noteWorktreeAgentActivity(state: AppState, worktreeId: string): void {
  // The floating workspace's row is synthetic: its stamp would never land, so every turn would persist.
  if (isFloatingWorkspaceId(worktreeId)) {
    return
  }
  const row = findKnownWorktreeById(state, worktreeId, 'local')
  if (!row) {
    return
  }
  const active = state.activeWorktreeId === worktreeId
  const last = activeTurn.get(state.bumpWorktreeActivity)
  const stamp = selectWorkspaceLastActivityAt(selectActivityStampsFor(state, row.id), row)
  const previous = active ? (last?.id === worktreeId ? last.at : 0) : stamp
  const now = Date.now()
  if (now - previous < RECENT_STAMP_THROTTLE_MS || stamp > now) {
    return
  }
  if (active) {
    activeTurn.set(state.bumpWorktreeActivity, { id: worktreeId, at: now })
  }
  state.bumpWorktreeActivity(worktreeId, { localAgent: true })
}
