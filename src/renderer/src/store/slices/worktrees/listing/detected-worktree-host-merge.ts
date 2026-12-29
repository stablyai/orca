import { structuralValuesEqual } from '../../../../../../shared/collections/structural-value-equality'
import type { ProjectHostSetup } from '../../../../../../shared/project/project-types'
import type {
  DetectedWorktree,
  DetectedWorktreeListResult
} from '../../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { sanitizeHostedReviewLinksForBranchClears } from '../metadata/hosted-review-link-mutation'
import { replaceKeptWorktreeIdsOfHost } from './kept-worktree-ids-by-host'
import {
  mergeWorktreesForHost,
  withRepoHostOwnership,
  worktreeMatchesHost
} from './worktree-host-ownership'
import { preserveConcurrentDetectedHeads } from './detected-worktree-head-identity'
import { preserveLocalSharedUnread } from '../../workspace-attention/shared-workspace-unread'
import type { WorktreeHostMatchOptions } from './worktree-slice-types'

export function mergeDetectedWorktreesForHost(
  current: DetectedWorktreeListResult | undefined,
  refreshed: DetectedWorktreeListResult,
  hostId: ExecutionHostId,
  listing: {
    setup?: ProjectHostSetup
    // Rows seen when the listing started, so a newer head patch survives an older listing.
    requestStartedDetectedWorktrees?: readonly DetectedWorktree[]
  },
  options?: WorktreeHostMatchOptions
): DetectedWorktreeListResult {
  // Why stamp first: a twin's review-clear tombstone matches rows by their owner stamp.
  let stamped: DetectedWorktree[] | null = null
  for (let index = 0; index < refreshed.worktrees.length; index++) {
    const worktree = refreshed.worktrees[index]
    const next = withRepoHostOwnership(worktree, hostId, listing.setup)
    if (next !== worktree) {
      stamped ??= [...refreshed.worktrees]
      stamped[index] = next
    }
  }
  const matchesHost = (worktree: DetectedWorktree) => worktreeMatchesHost(worktree, hostId, options)
  const refreshedForHost = preserveLocalSharedUnread(
    hostId,
    sanitizeHostedReviewLinksForBranchClears(stamped ?? refreshed.worktrees, current?.worktrees),
    current?.worktrees,
    matchesHost
  )
  const worktrees = preserveConcurrentDetectedHeads(
    mergeWorktreesForHost(current?.worktrees, refreshedForHost, hostId, options),
    listing.requestStartedDetectedWorktrees,
    current?.worktrees,
    matchesHost
  )
  // A failed listing says nothing about them.
  const kept = replaceKeptWorktreeIdsOfHost(
    current,
    hostId,
    refreshed.authoritative ? refreshed.keptWorktreeIds : current?.keptWorktreeIdsByHost?.[hostId]
  )
  if (
    current &&
    current.repoId === refreshed.repoId &&
    current.authoritative === refreshed.authoritative &&
    current.source === refreshed.source &&
    current.unavailableReason === refreshed.unavailableReason &&
    current.failureKind === refreshed.failureKind &&
    current.wslDistroStopped?.distro === refreshed.wslDistroStopped?.distro &&
    current.wslDistroStopped?.state === refreshed.wslDistroStopped?.state &&
    structuralValuesEqual(current.archivedInOrca, refreshed.archivedInOrca) &&
    structuralValuesEqual(current.keptWorktreeIdsByHost, kept.keptWorktreeIdsByHost) &&
    current.worktrees === worktrees
  ) {
    return current
  }
  return {
    ...refreshed,
    ...kept,
    worktrees
  }
}
