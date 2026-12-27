// How long a seated control's relay token counts, and the bounded hold that carries a control past
// its token's expiry while no relay keys can be obtained.
import { CONTROL_CONTINUITY_LIMITS } from '../../../../packages/relay-contract/src/control-continuity'
import type { EdgeClaims } from '../env'
import { PERSISTED_JWKS_MAX_STALE_MS } from '../jwks-persist'
import type { ControlAttachment } from './control-attachment'

// A control whose latest refresh failed only because no relay keys could be obtained (auth
// unreachable or refusing) is not closed 4401 at exp + grace: its credential was never judged,
// and closing every refreshing desktop at once turns an auth outage into a reconnect storm. The
// trade-off: during such an outage a held control can outlive its token by up to exp + 60 s +
// this. The mark only says "unjudged", and any connected client can produce it while keys are
// unavailable, so the hold is bounded three ways: anchored to the token's exp (retries never move
// it), under the control's 6 h lease, and with authActive false from exp, so it keeps only the
// existing control and splices (no new phone seats, invites or direct installs). 30 min is how
// long a stale key set is trusted in an outage (jwks-persist.ts).
export const KEYS_UNAVAILABLE_AUTH_GRACE_MS = PERSISTED_JWKS_MAX_STALE_MS
// Each hold ends up to this much earlier, at random, so controls held by one outage that outlasts
// the hold do not all close 4401 in the same instant.
const KEYS_UNAVAILABLE_AUTH_JITTER_MS = 6 * 60 * 1000

// Active until the relay token expires; after that the seat only drains (cells: drain-only).
export function authActive(a: ControlAttachment, now = Date.now()): boolean {
  return a.phase === 'active' && now <= a.claims.exp
}

// The keys-outage hold in force for the control's current token, if any.
export function authHold(a: ControlAttachment): { exp: number; until: number } | undefined {
  return a.authHeld?.exp === a.claims.exp && !a.authHeld.ended ? a.authHeld : undefined
}

// When the alarm closes an active control 4401 for expired authorization: exp + grace, or the
// end of the keys-outage hold the alarm granted it.
export function authCloseAt(a: ControlAttachment): number {
  return (
    authHold(a)?.until ?? a.claims.exp + CONTROL_CONTINUITY_LIMITS.expiredAuthExistingSpliceGraceMs
  )
}

// The latest refresh went unjudged (no relay keys), none has extended the token since, and this
// token was never held: a hold is granted at most once per token.
export function mayHoldThroughKeysOutage(a: ControlAttachment): boolean {
  const unjudged = a.keysUnavailableAt !== undefined && a.keysUnavailableAt > (a.lastRefreshAt ?? 0)
  return a.authHeld?.exp !== a.claims.exp && unjudged
}

export function holdThroughKeysOutage(a: ControlAttachment): void {
  const until =
    authCloseAt(a) +
    KEYS_UNAVAILABLE_AUTH_GRACE_MS -
    Math.round(Math.random() * KEYS_UNAVAILABLE_AUTH_JITTER_MS)
  a.authHeld = { exp: a.claims.exp, until }
}

export function sameIdentity(claims: EdgeClaims, current: EdgeClaims): boolean {
  return (
    claims.userId === current.userId &&
    claims.profileId === current.profileId &&
    claims.organizationId === current.organizationId &&
    claims.relayHostId === current.relayHostId
  )
}

// A verified refresh of the same identity. Judged, so it ends any keys-outage hold.
export function acceptRefresh(a: ControlAttachment, claims: EdgeClaims, extended: boolean): void {
  if (extended) {
    a.claims = claims
    a.lastRefreshAt = Date.now()
  }
  delete a.keysUnavailableAt
  // An unextended token keeps its spent hold (marked ended), so a later unjudged refresh cannot
  // hold the same exp again.
  if (extended) {
    delete a.authHeld
  } else if (a.authHeld) {
    a.authHeld.ended = true
  }
}

// Judged bad: no keys-outage hold for a socket that is only waiting for its close to finish.
export function rejectRefresh(a: ControlAttachment): void {
  delete a.keysUnavailableAt
  delete a.authHeld
}
