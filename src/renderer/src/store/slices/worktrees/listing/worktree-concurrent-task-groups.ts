import type { Worktree } from '../../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  agentTaskGroupWriteInFlight,
  agentTaskGroupWriteSentAt
} from '../../ui/agent-task-group-host-write'

/**
 * Keeps each row's task groups when they changed after the listing request started, while a
 * task-group write to that workspace is still pending, or when one was sent after the shared
 * listing began (`listingStartedAt`; a caller that joined it later took its snapshot too late).
 * Why: a task-group write does not advance the catalog version, so a listing built before the
 * write can still be applied after it. Its older groups would replace the newer set on the row,
 * and the next edit would build on them and send the host a set without the saved change.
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
    const workspaceKey = composeWorktreeHostIdentity(hostId, worktree.id)
    const sentAt = agentTaskGroupWriteSentAt(workspaceKey)
    const writtenSinceListingBegan =
      listingStartedAt !== undefined && sentAt !== undefined && sentAt >= listingStartedAt
    if (
      !changedSinceStart &&
      !writtenSinceListingBegan &&
      !agentTaskGroupWriteInFlight(workspaceKey)
    ) {
      continue
    }
    next ??= [...incoming]
    next[index] = { ...worktree, agentTaskGroups: latest.agentTaskGroups }
  }
  return next ?? incoming
}
