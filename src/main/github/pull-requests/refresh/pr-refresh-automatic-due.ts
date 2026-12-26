import type { GitHubPRRefreshCandidate } from '../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { hasStaleHead, refreshIntervalForCandidate } from './pr-refresh-candidate-policy'
import { timedPRRefreshCadence } from './pr-refresh-ease'

/** When a visible row's automatic follow-up is due under the current cadence: its validated
 *  interval after its data, now when it has none yet, or null when there is no timer for it (Off,
 *  or data even Default does not poll). Creation, retiming and the check before a start all use it. */
export function automaticDueAt(candidate: GitHubPRRefreshCandidate): number | null {
  const interval = refreshIntervalForCandidate(candidate, timedPRRefreshCadence())
  if (!Number.isFinite(interval)) {
    return null
  }
  return candidate.cachedFetchedAt == null || hasStaleHead(candidate)
    ? Date.now()
    : candidate.cachedFetchedAt + interval
}
