import { isNonNegativeSafeInteger } from '../../../remote-runtime/ssh/ssh-retained-payload-limits'

export type AgentSessionDeathEvidence = {
  kind: 'exit-observed' | 'kill-delivered' | 'pid-absent' | 'identity-mismatch'
  detail: string
  observedAt: number
  /** Fence of the owner (or reservation) this death is about; a fence names exactly one. Absent on
   *  evidence older builds wrote, which then speaks for no turn. */
  ownerFence?: number
  /** The provider exited unexpectedly and no failure held incoming mail at release. */
  resumeByMail?: true
  /** Orca closed an idle provider after a clean turn with no active failure; follow-up mail resumes it. */
  evictedIdle?: true
  /** Last liveness proof by the transport holder; absent for surface release, failed start or older evidence. */
  lastProvenAliveAt?: number
  /** Quit/update/crash when the provider died with its runtime; absent for independent/unknown death. Keep open strings and read with isAgentSessionOrcaStopCause. */
  runtimeEnd?: string
}

export function isAgentSessionDeathEvidence(
  value: unknown,
  maxDetailChars: number,
  maxIdLength: number
): value is AgentSessionDeathEvidence {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const evidence = value as Partial<AgentSessionDeathEvidence>
  const { observedAt, lastProvenAliveAt, ownerFence, runtimeEnd } = evidence
  const isBounded = (text: unknown, max: number): text is string =>
    typeof text === 'string' && text.length > 0 && text.length <= max
  return (
    (evidence.kind === 'exit-observed' ||
      evidence.kind === 'kill-delivered' ||
      evidence.kind === 'pid-absent' ||
      evidence.kind === 'identity-mismatch') &&
    isBounded(evidence.detail, maxDetailChars) &&
    isNonNegativeSafeInteger(observedAt) &&
    (ownerFence === undefined || isNonNegativeSafeInteger(ownerFence)) &&
    (evidence.resumeByMail === undefined || evidence.resumeByMail === true) &&
    (evidence.evictedIdle === undefined || evidence.evictedIdle === true) &&
    (lastProvenAliveAt === undefined ||
      (isNonNegativeSafeInteger(lastProvenAliveAt) && lastProvenAliveAt <= observedAt)) &&
    (runtimeEnd === undefined || isBounded(runtimeEnd, maxIdLength))
  )
}
