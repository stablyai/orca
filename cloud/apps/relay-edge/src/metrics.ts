// Spike metrics through Workers Analytics Engine. Without the binding (local dev) this is a no-op.
import type { Env } from './env'

export type MetricEvent =
  // label 'new' | 'rebind'; reason 'keepalive' | 'legacy' (took the keepalive offer or not);
  // double2 = ms from the upgrade to activation (the desktop gives up a connect after 15 s).
  | 'control_active'
  | 'control_close'
  // A control gone before activation: label = phase reached ('hello' | 'checking' | 'proof'),
  // value 1, double2 = ms since the upgrade (-1 if unknown), reason = close code. A 4401 in 'proof'
  // adds detail (blob6) = why it ended (host-relay/challenge-rejection.ts).
  | 'control_handshake_end'
  // A handshake the relay could not finish (storage or RPC failure), closed 4429: label = phase, reason = error name.
  | 'control_handshake_error'
  // A phone refused 4404/4409 for want of a seat: label 'no_control' | 'auth_expired' |
  // 'user_mismatch', so a connected-but-unseated desktop shows apart from an offline one.
  | 'phone_unseated'
  // The seat's socket refused a conn-open (closing): label = error name.
  | 'conn_open_send_failed'
  | 'phone_open'
  // A phone splice ended: label '<role>:<code>', reason = the splice phase it ended in
  // ('auth' | 'pending' | 'spliced'), so a phone that gives up while still authorizing shows apart.
  | 'phone_close'
  // A header-auth phone's authorizePhone: value = ms, label 'ok' | 'refused:<code>' | 'error' (RPC
  // threw, answered 4503) | 'closed' (the host closed the splice during the RPC) | 'abandoned' (the
  // phone hung up while the RPC was still in flight; value = ms since the upgrade).
  | 'phone_auth'
  | 'alarm_lag_ms'
  | 'pong_rtt_ms'
  | 'splice_bytes'
  // Every close the edge sends: label '<role>:<code>', reason in blob 4. Alerts: 4401 share, 4429/4503 spikes.
  | 'refuse'
  // One per database operation: label 'ok' | 'transient' | 'error', value = ms (Hyperdrive latency).
  | 'db_op'
  // Object backend daily sweep: label 'swept' | 'wiped'.
  | 'sweep'
  // Erasure index write from a host object's alarm (user-index.ts): label 'ok' | 'retry' |
  // 'unbound' (no USER_HOSTS binding in this deploy). Dark: only with the director endpoints on.
  | 'user_index'
  // Director admin calls: label '<op>:<outcome or status>' ('<op>:replay' for a reused jti).
  | 'admin'
  // Admin call accepted from a token without a jti (transitional, admin.ts): label '<op>'.
  | 'admin_no_jti'
  // Host auth-refresh frame: label 'extended' | 'unchanged' | 'invalid' | 'identity_changed' |
  // 'keys_unavailable' (no relay JWKS to judge it; the socket stays, unchanged).
  | 'auth_refresh'
  // Region probe host /health (region-probe.ts): label '<hint>:ok' | '<hint>:fail', value = ms of the
  // round trip to the region's probe object, place = the caller's colo.
  | 'region_probe'
  // Control upgrade answered 503 because no relay JWKS could be obtained: label 'keys_unavailable'.
  | 'control_upgrade'
  // Control closed 4401 for expired authorization: value = seconds since its last extending
  // refresh, label 'refreshed'; -1 and label 'never' when this socket never extended its token;
  // label 'keys_unavailable' when it was held for a keys outage (auth_expired_held) and the hold ran out.
  // double2 = seconds since the host's last inbound frame or keepalive, double3 = seconds since the
  // control became active (-1 if unknown); reason 'keepalive' | 'legacy'.
  | 'auth_expired_close'
  // Keys-outage hold of a control past exp + grace (its latest refresh could not be judged: no
  // relay keys). Label 'held' once per grant (at most once per token): value = seconds since that
  // refresh, double2 = seconds past exp. Label 'rescued' (a verified refresh extended the token) or
  // 'ended' (verified, not extended: it then expires as usual) once when a held control's hold
  // ends that way: value = seconds past the held exp. A hold that runs out is auth_expired_close
  // 'keys_unavailable'. Reason 'keepalive' | 'legacy'.
  | 'auth_expired_held'
  // Control closed for silence (host-relay/control-liveness.ts).
  | 'silence_close'
  // A host's control came back after its last control closed: value = seconds from when that
  // control was last known alive (silence closes) or closed (others) to this activation; label =
  // that close code; double2 = seconds between last-known-alive and the actual close.
  // reason 'keepalive' | 'legacy' of the new control.
  | 'reconnect_gap'
  // A host's control came back although its last one never closed here: the object was reset (code
  // update, runtime restart), which drops sockets without close events. Written instead of
  // reconnect_gap. A count only: the object cannot know when it was reset, and it usually starts
  // again only when the desktop returns. For the same reason label 'rebind' (else 'new') does not
  // mean a quick return. reason 'keepalive' | 'legacy'.
  | 'control_lost'
  // Pre-auth socket refused by the per-source limiter: label 'phone' | 'data' | 'health' | 'resolve'. Unpushed-host phones: 'not_on_edge'.
  | 'preauth_limited'
  | 'not_on_edge'
  // A phone upgrade to an address the phone added itself (phone-fallback-switch.ts): label 'allowed' |
  // 'refused' (403, the switch is on) | 'unreadable' (the switch could not be read: allowed).
  | 'phone_fallback'
  // A request carried an ingress header that failed to verify (wrong secret, skew, malformed).
  | 'ingress_refused'
  // A request from a token-mode front door's egress ranges that failed the trust rule: answered 403.
  | 'ingress_rejected'
  // An ingress mode is configured but malformed, so it is off: label names the problem (per isolate).
  | 'ingress_config_invalid'
  // Edge-native director endpoints (director.ts): label '<route>:<status>' ('assign:200',
  // 'connect:101'), or 'config:<problem>' for a malformed DIRECTOR_* setup (per isolate). Also,
  // besides the status: 'resolve:unassigned' (a host not held here), and from the host object
  // 'assign:elsewhere' / 'assign:take_back' / 'assign:owner_claim' (another account asked for the
  // host), and 'owner_transferred' once such a claim is proven. Alerts: alerts-rules.ts
  // (DIRECTOR_NON_STATUS_LABELS).
  // From the legacy director's pushes: 'legacy_<op>:refused' (DIRECTOR_TAKE_BACK), and
  // 'legacy_assign:devices_kept' (a push onto a natively assigned host left its devices alone) or
  // 'legacy_assign:owner_claim' (a push for another account, recorded as a claim).
  | 'director'
  // Director calls through a front door (front-door-director.ts): label '<route>:<status>', or
  // 'config:<problem>' for a malformed FRONT_DOOR_DIRECTOR (per isolate).
  | 'front_door_director'
  // A phone met a full host (32 live slots): label 'refused' (4429) | 'reclaimed' (it replaced its own
  // silent splice, SLOT_RECLAIM_SILENT_MS), reason = its credential kind, place = the desktop's.
  // value = distinct devices holding slots; double2 = slots of the dialing device; double3 = age of
  // the oldest slot in s (-1 unknown); double4..7 = slots whose phone last spoke < 1 min, < 5 min,
  // < 30 min, >= 30 min ago; double8 = unknown (older version, or still attaching); double9 = slots
  // silent both ways past the threshold (the reclaim one, else SILENCE_TIMEOUT_MS); double10 = those
  // of the dialing device; double11 = slots still waiting for the desktop.
  | 'slots_full'
  // A desktop's data socket refused before it could attach: label 'late:timeout' | 'late:phone_gone' |
  // 'late:data_gone' | 'late:closed' (value = ms since that connection ended) | 'duplicate' |
  // 'not_pending' | 'bad_ticket' | 'unknown' (value -1; includes a late one after the object slept) |
  // 'host_refused' (value -1): its ticket was good but the host object did not confirm it; reason
  // '4401' (the host no longer holds that connection) | '4429' (the call or its write failed).
  | 'data_refused'
  // A phone closed 4404 attach-timeout: label 'no_data' | 'data_unproven' (a data socket was
  // open but had not attached), reason = the desktop control's place, double2 = alarm lag in ms.
  | 'attach_timeout'
  // SPLICE_COLO_SAMPLE: label = the splice object's own colo, reason = the desktop's place.
  | 'splice_colo'

// blobs: [event, label, version, reason, place, detail?]; doubles: [value, ...extra]. place is the
// client's ingress '<continent>/<colo>' (e.g. 'AS/HKG'), '' where no client is involved. A verified
// ingress hop appends the client's country (as the ingress reports it, else the hop's) and the hop's
// name: 'AS/HKG/CN/cn' (continent/colo are then the hop's). One index per event for sampling.
// Heartbeat events (alarm_lag_ms, pong_rtt_ms) fire per host every ping interval; only 1 in
// HEARTBEAT_FACTOR is written, and Analytics Engine's _sample_interval does not know that. Those
// two events carry the factor as their last double (double2, as they pass no extra), so a count
// is sum(_sample_interval * double2). No other event has it.
const HEARTBEAT_FACTOR = 10

export function metric(
  env: Env,
  event: MetricEvent,
  value = 1,
  label = '',
  extra: number[] = [],
  reason = '',
  place = '',
  detail = ''
): void {
  const heartbeat = event === 'alarm_lag_ms' || event === 'pong_rtt_ms'
  if (heartbeat && Math.random() >= 1 / HEARTBEAT_FACTOR) {
    return
  }
  try {
    env.METRICS?.writeDataPoint({
      indexes: [event],
      blobs: [event, label, env.EDGE_VERSION ?? 'dev', reason, place, ...(detail ? [detail] : [])],
      doubles: heartbeat ? [value, ...extra, HEARTBEAT_FACTOR] : [value, ...extra]
    })
  } catch {
    // Metrics must never affect the relay path.
  }
}

// From the Worker's request (cf is absent in local dev).
export function requestPlace(
  request: Request,
  ingress?: { name: string; country?: string } | null
): string {
  const cf = (request as Request & { cf?: { colo?: string; continent?: string; country?: string } })
    .cf
  if (!cf) {
    return ingress ? `local/${ingress.name}` : 'local'
  }
  const place = `${cf.continent ?? '?'}/${cf.colo ?? '?'}`
  return ingress ? `${place}/${ingress.country ?? cf.country ?? '?'}/${ingress.name}` : place
}
