const MAX_REFRESH_ORDERING_WORKTREES = 1024
const strictUpstreamRefreshGenerationByWorktree = new Map<string, number>()
// Remote mutations fence only the upstream write: their follow-up refresh re-reads ahead/behind, not file status.
const remoteMutationGenerationByWorktree = new Map<string, number>()
const automaticRefreshGenerationByWorktree = new Map<string, number>()
// Advance the fence on apply, not start, so failed newer requests cannot veto an earlier good result.
const lastAppliedAutomaticGenerationByWorktree = new Map<string, number>()
const automaticUpstreamRefreshInFlightByWorktree = new Map<string, number>()

export type AutomaticRefreshOrder = {
  strictGeneration: number
  automaticGeneration: number
  remoteMutationGeneration: number
}

function trimGenerationsNotInFlight(generationByWorktree: Map<string, number>): void {
  for (const worktreeId of generationByWorktree.keys()) {
    if (generationByWorktree.size <= MAX_REFRESH_ORDERING_WORKTREES) {
      break
    }
    if (automaticUpstreamRefreshInFlightByWorktree.has(worktreeId)) {
      continue
    }
    generationByWorktree.delete(worktreeId)
  }
}

function trimRefreshOrderingState(): void {
  trimGenerationsNotInFlight(strictUpstreamRefreshGenerationByWorktree)
  trimGenerationsNotInFlight(remoteMutationGenerationByWorktree)
}

export function beginAutomaticUpstreamRefresh(worktreeId: string): AutomaticRefreshOrder {
  automaticUpstreamRefreshInFlightByWorktree.set(
    worktreeId,
    (automaticUpstreamRefreshInFlightByWorktree.get(worktreeId) ?? 0) + 1
  )
  const automaticGeneration = (automaticRefreshGenerationByWorktree.get(worktreeId) ?? 0) + 1
  automaticRefreshGenerationByWorktree.set(worktreeId, automaticGeneration)
  return {
    strictGeneration: strictUpstreamRefreshGenerationByWorktree.get(worktreeId) ?? 0,
    automaticGeneration,
    remoteMutationGeneration: remoteMutationGenerationByWorktree.get(worktreeId) ?? 0
  }
}

export function finishAutomaticUpstreamRefresh(worktreeId: string): void {
  const count = automaticUpstreamRefreshInFlightByWorktree.get(worktreeId) ?? 0
  if (count <= 1) {
    automaticUpstreamRefreshInFlightByWorktree.delete(worktreeId)
    automaticRefreshGenerationByWorktree.delete(worktreeId)
    lastAppliedAutomaticGenerationByWorktree.delete(worktreeId)
  } else {
    automaticUpstreamRefreshInFlightByWorktree.set(worktreeId, count - 1)
  }
  trimRefreshOrderingState()
}

function shouldApplyAutomaticUpstreamRefresh(
  worktreeId: string,
  order: AutomaticRefreshOrder,
  shouldApply?: () => boolean
): boolean {
  return (
    (strictUpstreamRefreshGenerationByWorktree.get(worktreeId) ?? 0) === order.strictGeneration &&
    order.automaticGeneration >= (lastAppliedAutomaticGenerationByWorktree.get(worktreeId) ?? 0) &&
    (shouldApply?.() ?? true)
  )
}

/** Advance the applied fence atomically before state writes so older concurrent results cannot overwrite newer data. */
export function claimAutomaticUpstreamRefreshApply(
  worktreeId: string,
  order: AutomaticRefreshOrder,
  shouldApply?: () => boolean
): boolean {
  if (!shouldApplyAutomaticUpstreamRefresh(worktreeId, order, shouldApply)) {
    return false
  }
  lastAppliedAutomaticGenerationByWorktree.set(
    worktreeId,
    Math.max(
      lastAppliedAutomaticGenerationByWorktree.get(worktreeId) ?? 0,
      order.automaticGeneration
    )
  )
  return true
}

function isUpstreamUnchangedByRemoteMutation(
  worktreeId: string,
  order: AutomaticRefreshOrder
): boolean {
  return (
    (remoteMutationGenerationByWorktree.get(worktreeId) ?? 0) === order.remoteMutationGeneration
  )
}

/** {@link shouldApplyAutomaticUpstreamRefresh} for an upstream write, which a later remote mutation also supersedes. */
export function shouldApplyAutomaticUpstreamStatus(
  worktreeId: string,
  order: AutomaticRefreshOrder,
  shouldApply?: () => boolean
): boolean {
  return (
    isUpstreamUnchangedByRemoteMutation(worktreeId, order) &&
    shouldApplyAutomaticUpstreamRefresh(worktreeId, order, shouldApply)
  )
}

/** {@link claimAutomaticUpstreamRefreshApply} for an upstream write, which a later remote mutation also supersedes. */
export function claimAutomaticUpstreamStatusApply(
  worktreeId: string,
  order: AutomaticRefreshOrder,
  shouldApply?: () => boolean
): boolean {
  return (
    isUpstreamUnchangedByRemoteMutation(worktreeId, order) &&
    claimAutomaticUpstreamRefreshApply(worktreeId, order, shouldApply)
  )
}

/** Call after a push, pull, fetch or rebase lands: polls that started earlier read the old ahead/behind. */
export function beginRemoteMutationUpstreamRefresh(worktreeId: string): void {
  remoteMutationGenerationByWorktree.set(
    worktreeId,
    (remoteMutationGenerationByWorktree.get(worktreeId) ?? 0) + 1
  )
  trimRefreshOrderingState()
}

export function beginStrictUpstreamRefresh(worktreeId: string): void {
  strictUpstreamRefreshGenerationByWorktree.set(
    worktreeId,
    (strictUpstreamRefreshGenerationByWorktree.get(worktreeId) ?? 0) + 1
  )
  trimRefreshOrderingState()
}
