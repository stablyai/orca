import type { GitHubPRRefreshCandidate } from '#shared/github/pull-requests/refresh/pull-request-refresh-types'
import { prEventListener } from './pr-event-listener'
import { QUIET_PR_REFRESH_INTERVAL_MS } from '#shared/github/pull-requests/refresh/pr-quiet-refresh'
import {
  hasPendingMergeability,
  hasStaleHead,
  refreshKey,
  refreshIntervalForCandidate
} from './pr-refresh-candidate-policy'
import { timedPRRefreshCadence } from './pr-refresh-ease'

// Unselected rows of one interval come due together, so one request can read several of them.
const SHARED_DUE_STEP_MS = 30_000

/** When a visible row's automatic follow-up is due under the current cadence: its validated
 *  interval after its data, now when it has none yet, or null when there is no timer for it (Off,
 *  or data even Default does not poll). Creation, retiming and the check before a start all use it. */
export function automaticDueAt(candidate: GitHubPRRefreshCandidate): number | null {
  const timed = refreshIntervalForCandidate(candidate, timedPRRefreshCadence())
  // GitHub events do not announce when a pending PR becomes mergeable.
  const interval =
    prEventListener.covers(refreshKey(candidate), candidate.cachedFetchedAt) &&
    !hasPendingMergeability(candidate)
      ? Math.max(timed, QUIET_PR_REFRESH_INTERVAL_MS)
      : timed
  if (!Number.isFinite(interval)) {
    return null
  }
  if (candidate.cachedFetchedAt == null || hasStaleHead(candidate)) {
    return Date.now()
  }
  const dueAt = candidate.cachedFetchedAt + interval
  return candidate.isSelected ? dueAt : Math.ceil(dueAt / SHARED_DUE_STEP_MS) * SHARED_DUE_STEP_MS
}
