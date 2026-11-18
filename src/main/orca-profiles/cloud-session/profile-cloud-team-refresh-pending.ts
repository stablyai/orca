// A team switch saved while its forced session refresh failed: the access token still speaks for
// the old team, so the next fresh-session read refreshes regardless of expiry (then drops any
// sandbox token minted in between). Process memory is enough: a restart refreshes on first use.
import { bumpOrcaCloudTokenEpoch } from '../cloud-token-epoch'

const pending = new Set<string>()

export function markOrcaCloudTeamRefreshPending(profileId: string): void {
  pending.add(profileId)
}

export function isOrcaCloudTeamRefreshPending(profileId: string): boolean {
  return pending.has(profileId)
}

/** The session now speaks for the selected team. */
export function settleOrcaCloudTeamRefresh(profileId: string): void {
  if (pending.delete(profileId)) {
    bumpOrcaCloudTokenEpoch()
  }
}
