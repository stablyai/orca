import type { GitHubPRRefreshCandidate } from '../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { prEventListener } from './pr-event-listener'
import { QUIET_PR_REFRESH_INTERVAL_MS } from '../../../../shared/github/pull-requests/refresh/pr-quiet-refresh'
import {
  hasStaleHead,
  refreshKey,
  refreshIntervalForCandidate
} from './pr-refresh-candidate-policy'
import { timedPRRefreshCadence } from './pr-refresh-ease'

/** When a visible row's automatic follow-up is due under the current cadence: its validated
 *  interval after its data, now when it has none yet, or null when there is no timer for it (Off,
 *  or data even Default does not poll). Creation, retiming and the check before a start all use it. */
export function automaticDueAt(candidate: GitHubPRRefreshCandidate): number | null {
  const timed = refreshIntervalForCandidate(candidate, timedPRRefreshCadence())
  // Events announce a push, a finished check suite, a review or a merge; timed reads catch the rest.
  const interval = prEventListener.covers(refreshKey(candidate), candidate.cachedFetchedAt)
    ? Math.max(timed, QUIET_PR_REFRESH_INTERVAL_MS)
    : timed
  if (!Number.isFinite(interval)) {
    return null
  }
  return candidate.cachedFetchedAt == null || hasStaleHead(candidate)
    ? Date.now()
    : candidate.cachedFetchedAt + interval
}
