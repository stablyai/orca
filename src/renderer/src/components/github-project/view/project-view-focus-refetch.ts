/** Automatic Tasks project rereads wait this long so focus and navigation stay inside GitHub rate limits. */
export const PROJECT_VIEW_SHOW_REFETCH_MIN_INTERVAL_MS = 45_000

function latestProjectViewReadAt(
  cacheFetchedAt: number | null,
  attemptAt: number | null
): number | null {
  if (cacheFetchedAt === null) {
    return attemptAt
  }
  if (attemptAt === null) {
    return cacheFetchedAt
  }
  return Math.max(cacheFetchedAt, attemptAt)
}

/** Whether opening the project or focusing the window should start another table read. */
export function shouldRefetchProjectViewOnShow(input: {
  now: number
  cacheFetchedAt: number | null
  attemptAt: number | null
  inFlight: boolean
  minIntervalMs?: number
}): boolean {
  if (input.inFlight) {
    return false
  }
  const lastReadAt = latestProjectViewReadAt(input.cacheFetchedAt, input.attemptAt)
  if (lastReadAt === null) {
    return true
  }
  const minIntervalMs = input.minIntervalMs ?? PROJECT_VIEW_SHOW_REFETCH_MIN_INTERVAL_MS
  return input.now - lastReadAt >= minIntervalMs
}
