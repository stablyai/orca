import { isNonNegativeSafeInteger } from '../../../remote-runtime/ssh/ssh-retained-payload-limits'

const MAX_ID_LENGTH = 512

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

const isBounded = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH

export function isAgentSessionDeathEvidence(value: unknown): value is AgentSessionDeathEvidence {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const kind: unknown = Reflect.get(value, 'kind')
  const detail: unknown = Reflect.get(value, 'detail')
  const observedAt: unknown = Reflect.get(value, 'observedAt')
  const ownerFence: unknown = Reflect.get(value, 'ownerFence')
  const resumeByMail: unknown = Reflect.get(value, 'resumeByMail')
  const evictedIdle: unknown = Reflect.get(value, 'evictedIdle')
  const lastProvenAliveAt: unknown = Reflect.get(value, 'lastProvenAliveAt')
  const runtimeEnd: unknown = Reflect.get(value, 'runtimeEnd')
  return (
    (kind === 'exit-observed' ||
      kind === 'kill-delivered' ||
      kind === 'pid-absent' ||
      kind === 'identity-mismatch') &&
    isBounded(detail) &&
    isNonNegativeSafeInteger(observedAt) &&
    (ownerFence === undefined || isNonNegativeSafeInteger(ownerFence)) &&
    [resumeByMail, evictedIdle].every((v) => v === undefined || v === true) &&
    (lastProvenAliveAt === undefined ||
      (isNonNegativeSafeInteger(lastProvenAliveAt) && lastProvenAliveAt <= observedAt)) &&
    (runtimeEnd === undefined || isBounded(runtimeEnd))
  )
}
