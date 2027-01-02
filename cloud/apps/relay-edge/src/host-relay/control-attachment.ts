// What a host control socket carries across hibernation. Stored by the runtime with the socket, so
// a deploy or a rollback reads what the other version wrote.
import type { EdgeClaims } from '../env'

export type ControlAttachment = {
  k: 'control'
  // 'checking': the hello arrived and the assignment check is in flight. Its deadline closes
  // 4429 (transient), never 4401, so a slow database cannot look like a bad credential.
  phase: 'hello' | 'checking' | 'proof' | 'active'
  claims: EdgeClaims
  origin: string
  caps: string[]
  deadline: number
  challengeId?: string
  expectedProof?: string
  // `assignmentEpoch` is absent on attachments from before it was kept.
  hello?: { assignmentEpoch?: number; previousGeneration?: number; controlResumeSecret?: string }
  // Decided at hello, as the cells do: it is part of the proof transcript.
  rebind?: boolean
  generation?: number
  // Last inbound frame of any kind once active (named for pongs, which used to be the only signal).
  lastPongAt?: number
  lastPingAt?: number
  leaseExpiresAt?: number
  // Last auth-refresh that extended the token (absent on attachments from before this field).
  lastRefreshAt?: number
  // Last auth-refresh the relay could not judge for want of keys (no verdict on the token). Judged
  // refreshes clear it; it counts only while later than lastRefreshAt (keysUnjudged), so a mark
  // an older deploy left behind across an extension never qualifies.
  keysUnavailableAt?: number
  // The alarm's keys-outage hold past exp + grace: closed 4401 at `until`. Honoured only while
  // `exp` is still the control's claims.exp (authHold), so a hold an older deploy kept across an
  // extension can never close the control before its new expiry. `ended`: a verified refresh that
  // did not extend the token ended it; kept so the same exp is never held again.
  authHeld?: { exp: number; until: number; ended?: true }
  // Client ingress '<continent>/<colo>', for metrics.
  place?: string
  // The host took the keepalive offer: it sends the keepalive frame, which the runtime answers
  // without waking this object, so the alarm sends it no pings (ControlSockets.keepalive).
  clientKeepalive?: boolean
  // A keepalive control found silent: one relay ping sent at this time (ControlLiveness.probeSilent).
  probeAt?: number
  // Upgrade and activation times, for metrics (absent on attachments from before these fields).
  openedAt?: number
  activeAt?: number
}

// A control and what it carries. A seat is active; it serves the host's phones.
export type Control = { ws: WebSocket; a: ControlAttachment }

export const NO_DEADLINE = Number.MAX_SAFE_INTEGER
