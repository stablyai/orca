import type { Worktree } from '../../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  agentTaskGroupsSavedOnHostAt,
  agentTaskGroupWriteInFlight
} from '../../ui/agent-task-group-host-write'

/**
 * Keeps each row's task groups over a listing that may have read the host before this device's
 * latest saved change. A listing's answer can lack a change unless the host confirmed saving it
 * before the listing began, so the row keeps its groups when:
 * - the host confirmed a save (an edit or the move) after the shared listing began
 *   (`listingStartedAt`, which a caller joining the listing later shares);
 * - a write to that workspace is still pending; or
 * - the row's groups changed after this caller's request started.
 * A refused write changed nothing on the host, so its refetch still restores the host's set.
 * Why: a task-group write does not advance the catalog version, so an older listing can still be
 * applied after it, and the next edit would build on its set and send the host one without the
 * saved change.
 */
export function preserveConcurrentAgentTaskGroups<T extends Worktree>(
  incoming: T[],
  requestStarted: readonly Worktree[] | undefined,
  current: readonly Worktree[] | undefined,
  hostId: ExecutionHostId,
  matchesRefreshHost: (worktree: Worktree) => boolean,
  listingStartedAt?: number
): T[] {
  if (!current) {
    return incoming
  }
  const startedById = new Map<string, Worktree>()
  for (const worktree of requestStarted ?? []) {
    if (matchesRefreshHost(worktree)) {
      startedById.set(worktree.id, worktree)
    }
  }
  const currentById = new Map<string, Worktree>()
  for (const worktree of current) {
    if (matchesRefreshHost(worktree)) {
      currentById.set(worktree.id, worktree)
    }
  }
  let next: T[] | null = null
  for (let index = 0; index < incoming.length; index++) {
    const worktree = incoming[index]
    const latest = currentById.get(worktree.id)
    if (!latest || latest.agentTaskGroups === worktree.agentTaskGroups) {
      continue
    }
    const started = startedById.get(worktree.id)
    const changedSinceStart =
      started !== undefined && started.agentTaskGroups !== latest.agentTaskGroups
    // Keyed by the row's own host, as edits are: an SSH workspace listed through a paired runtime
    // keeps its SSH host on the row, so the listing's host would name another workspace.
    const workspaceKey = composeWorktreeHostIdentity(latest.hostId ?? hostId, worktree.id)
    const savedAt = agentTaskGroupsSavedOnHostAt(workspaceKey)
    const savedSinceListingBegan =
      listingStartedAt !== undefined && savedAt !== undefined && savedAt >= listingStartedAt
    if (
      !changedSinceStart &&
      !savedSinceListingBegan &&
      !agentTaskGroupWriteInFlight(workspaceKey)
    ) {
      continue
    }
    next ??= [...incoming]
    next[index] = { ...worktree, agentTaskGroups: latest.agentTaskGroups }
  }
  return next ?? incoming
}
