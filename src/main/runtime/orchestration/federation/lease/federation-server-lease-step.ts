import type {
  FederationAwayReason,
  FederationLeaseEvent,
  FederationLeaseEvidence,
  FederationLostReason,
  FederationServerCondition,
  FederationServerLease
} from '../../../../../shared/orchestration/federation/federation-lease-contract'

/** What one probe of a paired server found, or what the owner decided about it. */
export type FederationProbeOutcome =
  | {
      kind: 'answered'
      runtimeId: string
      hostIncarnation: string | null
      peerFingerprint: string
      wakeHolds?: { dispatchId: string; wokeAt: string }[]
      gatewayPaused?: boolean
    }
  /** condition: the server was unpaired here; still only silence until evidence or the user says lost. */
  | { kind: 'unreachable'; condition?: FederationServerCondition }
  | { kind: 'lost'; reason: FederationLostReason }
  | { kind: 'left' }

export type ServerStepInput = {
  environmentId: string
  environmentName: string | null
  outcome: FederationProbeOutcome
  /** Only read while the lease is suspect; a gone verdict is what turns silence into lost. */
  evidence: FederationLeaseEvidence | null
  /** Why the host counts as away now, from its pool or class; silence then means away, not suspect. */
  away?: FederationAwayReason | null
  now: number
  /** No lease lapses from before the monitor started, so a coordinator restart is not a mass loss. */
  watchedSince: number
  suspectAfterMs: number
  /** How long a quiet laptop is only suspect before it counts as away, so a network blip moves nothing. */
  laptopGraceMs?: number
  /** Away longer than this is lost (away_ttl), except a suspended pool member; absent, never by time. */
  awayMaxMs?: number
}

export type ServerStep = {
  lease: FederationServerLease
  events: FederationLeaseEvent[]
  /** The host restarted: work it ran before is gone unless something resumed it. */
  hostRestarted: boolean
  /** It restarted while away on purpose (a suspended pod resumed, a laptop rebooted): planned, not a fault. */
  afterAway: boolean
}

const iso = (ms: number): string => new Date(ms).toISOString()

const unchanged = (lease: FederationServerLease): ServerStep => ({
  lease,
  events: [],
  hostRestarted: false,
  afterAway: false
})

export function emptyServerLease(
  environmentId: string,
  environmentName: string | null = null
): FederationServerLease {
  return {
    environmentId,
    environmentName,
    state: 'live',
    runtimeId: null,
    hostIncarnation: null,
    lastSeenAt: null,
    suspectSince: null,
    lostAt: null,
    lostReason: null,
    condition: null,
    awaySince: null,
    awayReason: null,
    awayExpected: false,
    wakeHolds: [],
    gatewayPaused: false,
    evidence: null
  }
}

export function stepServerLease(
  prev: FederationServerLease | null,
  input: ServerStepInput
): ServerStep {
  const base = prev ?? emptyServerLease(input.environmentId, input.environmentName)
  const { outcome } = input
  const named = {
    ...base,
    environmentName: input.environmentName ?? base.environmentName,
    condition: outcome.kind === 'unreachable' ? (outcome.condition ?? null) : base.condition
  }
  // Only the owner brings a host back from leaving; a stray answer does not.
  if (outcome.kind === 'answered' && named.state !== 'left') {
    return answeredStep(named, outcome, input.now)
  }
  // An explicit decision always stands, even on a lost server: it re-stamps the loss, so work started since is covered.
  if (outcome.kind === 'lost') {
    return lostStep(named, outcome.reason, input.evidence, input.now)
  }
  if (outcome.kind === 'left') {
    const left: FederationServerLease = {
      ...named,
      state: 'left',
      awaySince: null,
      awayReason: null
    }
    return { ...unchanged(left), events: [{ kind: 'server_left', lease: left }] }
  }
  if (outcome.kind === 'answered' || named.state === 'lost' || named.state === 'left') {
    return unchanged(named)
  }
  if (named.state === 'away') {
    const awaySince = Date.parse(named.awaySince ?? '') || input.now
    // A suspended pool member waits for its pool, however long; anything else away has a limit.
    const limited = input.awayMaxMs !== undefined && named.awayReason !== 'pool_suspended'
    if (limited && input.now - awaySince >= (input.awayMaxMs ?? 0)) {
      return lostStep(named, 'away_ttl', null, input.now)
    }
    return unchanged(named)
  }
  const awayReason = input.away ?? (named.awayExpected ? 'owner' : null)
  // A pool that suspended its member says so before any silence; an owner's or a laptop's waits for one.
  const lastSeen = Math.max(Date.parse(named.lastSeenAt ?? '') || 0, input.watchedSince)
  const silent = input.now - lastSeen >= input.suspectAfterMs
  const graceOver =
    awayReason === 'laptop_silent'
      ? input.now - lastSeen >= Math.max(input.suspectAfterMs, input.laptopGraceMs ?? 0)
      : silent
  if (awayReason && (graceOver || awayReason === 'pool_suspended' || awayReason === 'notice')) {
    const away: FederationServerLease = {
      ...named,
      state: 'away',
      awaySince: iso(input.now),
      awayReason,
      suspectSince: null
    }
    // dispatchIds are filled in by the monitor, which knows the server's work.
    return { ...unchanged(away), events: [{ kind: 'server_away', lease: away, dispatchIds: [] }] }
  }
  if (!silent) {
    return unchanged(named)
  }
  if (named.state === 'suspect' && input.evidence?.verdict === 'gone') {
    return lostStep(named, 'evidence_gone', input.evidence, input.now)
  }
  if (named.state === 'suspect') {
    return unchanged(input.evidence ? { ...named, evidence: input.evidence } : named)
  }
  const suspect: FederationServerLease = {
    ...named,
    state: 'suspect',
    suspectSince: iso(input.now),
    evidence: input.evidence ?? named.evidence
  }
  return {
    ...unchanged(suspect),
    events: [{ kind: 'server_suspect', lease: suspect, dispatchIds: [] }]
  }
}

function answeredStep(
  prev: FederationServerLease,
  outcome: Extract<FederationProbeOutcome, { kind: 'answered' }>,
  now: number
): ServerStep {
  const lease: FederationServerLease = {
    ...prev,
    state: 'live',
    runtimeId: outcome.runtimeId,
    hostIncarnation: outcome.hostIncarnation ?? prev.hostIncarnation,
    lastSeenAt: iso(now),
    suspectSince: null,
    lostAt: null,
    lostReason: null,
    condition: null,
    awaySince: null,
    awayReason: null,
    // An owner's mark covers one away period; a later silence is judged afresh.
    awayExpected: prev.state === 'away' ? false : prev.awayExpected,
    wakeHolds: outcome.wakeHolds ?? [],
    gatewayPaused: outcome.gatewayPaused === true,
    evidence: null
  }
  const { wakeHolds } = lease
  const events: FederationLeaseEvent[] = []
  const known = new Set(prev.wakeHolds.map((hold) => `${hold.dispatchId}@${hold.wokeAt}`))
  const fresh = wakeHolds.filter((hold) => !known.has(`${hold.dispatchId}@${hold.wokeAt}`))
  if (fresh.length > 0) {
    events.push({ kind: 'server_woke', lease, dispatchIds: fresh.map((hold) => hold.dispatchId) })
  }
  if (prev.state !== 'live') {
    events.push({ kind: 'server_recovered', lease })
  }
  if (prev.runtimeId && prev.runtimeId !== outcome.runtimeId) {
    events.push({ kind: 'server_restarted', lease, previousRuntimeId: prev.runtimeId })
  }
  const hostRestarted =
    prev.hostIncarnation !== null &&
    outcome.hostIncarnation !== null &&
    prev.hostIncarnation !== outcome.hostIncarnation
  return { lease, events, hostRestarted, afterAway: prev.state === 'away' }
}

function lostStep(
  prev: FederationServerLease,
  reason: FederationLostReason,
  evidence: FederationLeaseEvidence | null,
  now: number
): ServerStep {
  const lease: FederationServerLease = {
    ...prev,
    state: 'lost',
    lostAt: iso(now),
    lostReason: reason,
    evidence: evidence ?? prev.evidence
  }
  // dispatchIds are filled in by the monitor, which knows the server's work.
  return { ...unchanged(lease), events: [{ kind: 'server_lost', lease, dispatchIds: [] }] }
}
