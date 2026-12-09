import type { PtyRegistrationClaim } from '../records/runtime-terminal-state-records'
import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type { PtyLivenessVerdict } from '../../../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { terminalExitError } from '../../../../shared/terminal/pty/lifecycle/terminal-start-failure'

export function createPtyRegistrationClaim(
  prior: PtyRegistrationClaim | undefined,
  incarnationId?: PtyIncarnationId,
  launchToken?: string
): PtyRegistrationClaim {
  const sameProcess = Boolean(incarnationId && prior?.incarnationId === incarnationId)
  const token = sameProcess ? (prior?.launchToken ?? launchToken) : launchToken
  return {
    incarnationId: incarnationId ?? null,
    ...(token ? { launchToken: token } : {}),
    ...(sameProcess && prior?.certifiedExit ? { certifiedExit: prior.certifiedExit } : {}),
    exitedIncarnations: new Set(sameProcess ? prior?.exitedIncarnations : undefined)
  }
}

export function bindPtyRegistrationToken(
  claim: PtyRegistrationClaim | undefined,
  incarnationId: PtyIncarnationId | undefined,
  launchToken: string | undefined
): PtyRegistrationClaim | undefined {
  if (!claim || !launchToken || !incarnationId || claim.incarnationId !== incarnationId) {
    return
  }
  claim.launchToken ??= launchToken
  return claim
}

export function assertPtyRegistrationDidNotExit(
  claim: PtyRegistrationClaim | undefined,
  verdict: PtyLivenessVerdict | undefined,
  candidateIncarnation?: PtyIncarnationId
): void {
  const exits = claim?.exitedIncarnations
  if (
    exits?.size &&
    (candidateIncarnation === undefined || exits.has(null) || exits.has(candidateIncarnation))
  ) {
    const cause =
      candidateIncarnation !== undefined &&
      verdict?.status === 'exited' &&
      verdict.incarnationId === candidateIncarnation
        ? verdict.cause
        : undefined
    throw terminalExitError('agent_session_exited_during_start', cause, candidateIncarnation)
  }
}

export function certifyPtyRegistrationReplyExit(
  claim: PtyRegistrationClaim | undefined,
  reply: { incarnationId?: PtyIncarnationId; exitedBeforeSpawnReply?: true } | null,
  observedAt: number
): PtyRegistrationClaim | undefined {
  if (
    !claim?.launchToken ||
    !reply?.exitedBeforeSpawnReply ||
    (claim.incarnationId !== null && claim.incarnationId !== reply.incarnationId)
  ) {
    return
  }
  if (
    claim.certifiedExit &&
    claim.certifiedExit.incarnationId !== (reply.incarnationId ?? claim.incarnationId)
  ) {
    return
  }
  if (!claim.certifiedExit) {
    claim.certifiedExit = { incarnationId: reply.incarnationId ?? claim.incarnationId, observedAt }
  }
  return claim
}
