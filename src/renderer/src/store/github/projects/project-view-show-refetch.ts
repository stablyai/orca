import { inflightProjectViewRequests } from '../requests/request-coordination'

/** Cooldown before the same project view (source, project, view, and query) is reread automatically. */
export const PROJECT_VIEW_SHOW_REFETCH_MIN_INTERVAL_MS = 45_000

const lastProviderReadAt = new Map<string, number>()

/** A cache hit must not call this. Only a provider read moves that view's cooldown. */
export function noteProjectViewProviderRead(requestKey: string, at = Date.now()): void {
  lastProviderReadAt.set(requestKey, at)
}

export function projectViewProviderReadAt(requestKey: string): number | undefined {
  return lastProviderReadAt.get(requestKey)
}

/** A failed read stores the failure time. The provider-read start already covers that attempt. */
export function projectViewRefetchCacheTime(entry: {
  fetchedAt: number
  error?: unknown
}): number | undefined {
  return entry.error ? undefined : entry.fetchedAt
}

/** True when this view's provider read is in flight or still inside its cooldown. Other views are unaffected. */
export function projectViewBackgroundRefetchBlocked(
  requestKey: string,
  now = Date.now(),
  cachedFetchedAt?: number
): boolean {
  if (inflightProjectViewRequests.has(requestKey)) {
    return true
  }
  const lastReadAt = lastProviderReadAt.get(requestKey)
  let newest = lastReadAt
  if (cachedFetchedAt !== undefined && (newest === undefined || cachedFetchedAt > newest)) {
    newest = cachedFetchedAt
  }
  return newest !== undefined && now - newest < PROJECT_VIEW_SHOW_REFETCH_MIN_INTERVAL_MS
}
