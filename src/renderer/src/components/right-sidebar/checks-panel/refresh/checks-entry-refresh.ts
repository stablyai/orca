// Each entry refresh costs several GitHub calls, so quick tab switches must not repeat it.
export const ENTRY_REFRESH_GRACE_MS = 15_000
export const ENTRY_REFRESH_MERGEABILITY_PENDING_MS = 2_500

export type EntryRefreshInput = {
  prFetchedAt: number | undefined
  checksFetchedAt: number | undefined
  commentsFetchedAt: number | undefined
  prNumber: number | null
  now: number
  graceMs?: number
  mergeabilityPending?: boolean
  mergeabilityPendingGraceMs?: number
}

/** Refresh stale/missing PR results; require checks/comments freshness only when a PR number is known. */
export function shouldEntryRefresh(input: EntryRefreshInput): boolean {
  const {
    prFetchedAt,
    checksFetchedAt,
    commentsFetchedAt,
    prNumber,
    now,
    mergeabilityPending = false
  } = input
  const graceMs = input.graceMs ?? ENTRY_REFRESH_GRACE_MS
  const cutoff = now - graceMs
  const prCutoff = mergeabilityPending
    ? now - (input.mergeabilityPendingGraceMs ?? ENTRY_REFRESH_MERGEABILITY_PENDING_MS)
    : cutoff

  if (prFetchedAt === undefined || prFetchedAt < prCutoff) {
    return true
  }

  if (prNumber !== null) {
    if (checksFetchedAt === undefined || checksFetchedAt < cutoff) {
      return true
    }
    if (commentsFetchedAt === undefined || commentsFetchedAt < cutoff) {
      return true
    }
  }

  return false
}

export function getEntryRefreshPlan(input: EntryRefreshInput): {
  shouldRefresh: boolean
  refreshChecks: boolean
  refreshComments: boolean
} {
  if (!shouldEntryRefresh(input)) {
    return { shouldRefresh: false, refreshChecks: false, refreshComments: false }
  }
  const cutoff = input.now - (input.graceMs ?? ENTRY_REFRESH_GRACE_MS)
  return {
    shouldRefresh: true,
    refreshChecks:
      input.prNumber !== null &&
      (input.checksFetchedAt === undefined || input.checksFetchedAt < cutoff),
    refreshComments:
      input.prNumber !== null &&
      (input.commentsFetchedAt === undefined || input.commentsFetchedAt < cutoff)
  }
}
