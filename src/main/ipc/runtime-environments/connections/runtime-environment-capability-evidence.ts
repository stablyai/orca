import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'

export type RuntimeEnvironmentCapabilityVerdict = 'capable' | 'absent'

export type RuntimeEnvironmentCapabilityEvidence = {
  environmentId: string
  pairingKey: string
  epoch: number
  sequence: number
}

export type RuntimeEnvironmentCapabilityOutcome =
  | { kind: 'supported'; evidence: RuntimeEnvironmentCapabilityEvidence; runtimeId: string }
  | { kind: 'unsupported'; evidence: RuntimeEnvironmentCapabilityEvidence; runtimeId: string }
  | { kind: 'stale_incarnation' }

type AcceptedEvidence = {
  evidence: RuntimeEnvironmentCapabilityEvidence
  verdict: RuntimeEnvironmentCapabilityVerdict
  runtimeId: string
}

type EvidenceState = {
  epoch: number
  nextSequence: number
  accepted: AcceptedEvidence | null
}

const evidenceByEnvironment = new Map<string, EvidenceState>()
// Process-wide, so an entry deleted on removal and recreated later never reuses an epoch that
// in-flight evidence captured before the deletion.
let epochSequence = 0

export function resetRuntimeEnvironmentCapabilityEvidence(): void {
  evidenceByEnvironment.clear()
}

export function clearRuntimeEnvironmentCapabilityEvidence(environmentId: string): void {
  evidenceByEnvironment.delete(environmentId)
}

function stateFor(environmentId: string): EvidenceState {
  let state = evidenceByEnvironment.get(environmentId)
  if (!state) {
    state = { epoch: ++epochSequence, nextSequence: 0, accepted: null }
    evidenceByEnvironment.set(environmentId, state)
  }
  return state
}

export function captureRuntimeEnvironmentCapabilityEvidence(
  environmentId: string,
  connection: PairedRuntimeConnection
): RuntimeEnvironmentCapabilityEvidence {
  const state = stateFor(environmentId)
  return {
    environmentId,
    pairingKey: runtimeEnvironmentConnectionPairingKey(connection),
    epoch: state.epoch,
    sequence: ++state.nextSequence
  }
}

export function advanceRuntimeEnvironmentCapabilityIncarnation(environmentId: string): void {
  const state = stateFor(environmentId)
  state.epoch = ++epochSequence
  state.accepted = null
}

export function getRuntimeEnvironmentCapabilityIncarnation(environmentId: string): number {
  return stateFor(environmentId).epoch
}

export function applyRuntimeEnvironmentCapabilityVerdict(args: {
  evidence: RuntimeEnvironmentCapabilityEvidence
  verdict: RuntimeEnvironmentCapabilityVerdict
  runtimeId: string
}): boolean {
  // Evidence always comes from a live entry; none means it was retired (e.g. its server removed),
  // so a late verdict must not allocate a fresh entry for it.
  const state = evidenceByEnvironment.get(args.evidence.environmentId)
  if (
    !state ||
    args.evidence.epoch !== state.epoch ||
    (state.accepted !== null && args.evidence.sequence <= state.accepted.evidence.sequence)
  ) {
    return false
  }
  state.accepted = {
    evidence: args.evidence,
    verdict: args.verdict,
    runtimeId: args.runtimeId
  }
  return true
}

export function runtimeEnvironmentCapabilityOutcome(
  evidence: RuntimeEnvironmentCapabilityEvidence,
  verdict: RuntimeEnvironmentCapabilityVerdict,
  runtimeId: string
): RuntimeEnvironmentCapabilityOutcome {
  return {
    kind: verdict === 'capable' ? 'supported' : 'unsupported',
    evidence,
    runtimeId
  }
}

export function getAcceptedRuntimeEnvironmentCapabilityOutcome(
  environmentId: string,
  connection: PairedRuntimeConnection,
  runtimeId: string | null
): RuntimeEnvironmentCapabilityOutcome | null {
  const accepted = evidenceByEnvironment.get(environmentId)?.accepted
  if (
    !accepted ||
    accepted.evidence.pairingKey !== runtimeEnvironmentConnectionPairingKey(connection) ||
    (runtimeId !== null && accepted.runtimeId !== runtimeId)
  ) {
    return null
  }
  return runtimeEnvironmentCapabilityOutcome(
    accepted.evidence,
    accepted.verdict,
    accepted.runtimeId
  )
}

export function isRuntimeEnvironmentCapabilityOutcomeCurrent(
  outcome: RuntimeEnvironmentCapabilityOutcome
): boolean {
  if (outcome.kind === 'stale_incarnation') {
    return false
  }
  const state = evidenceByEnvironment.get(outcome.evidence.environmentId)
  if (!state || outcome.evidence.epoch !== state.epoch) {
    return false
  }
  const accepted = state.accepted
  if (!accepted || accepted.evidence.sequence <= outcome.evidence.sequence) {
    return true
  }
  return (
    ((outcome.kind === 'supported' && accepted.verdict === 'capable') ||
      (outcome.kind === 'unsupported' && accepted.verdict === 'absent')) &&
    accepted.runtimeId === outcome.runtimeId
  )
}

export function isRuntimeEnvironmentCapabilityPaused(environmentId: string): boolean {
  return evidenceByEnvironment.get(environmentId)?.accepted?.verdict === 'absent'
}

export function runtimeEnvironmentConnectionPairingKey(
  connection: PairedRuntimeConnection
): string {
  return [connection.endpoint, connection.credential.deviceToken, connection.hostPublicKeyB64].join(
    '\0'
  )
}
