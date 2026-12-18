import type { PtyRegistrationClaim } from '../../../runtime/terminal/records/runtime-terminal-state-records'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import { classifyError } from '../../../telemetry/classify-error'
import { track } from '../../../telemetry/client'
import { getCohortAtEmit } from '../../../telemetry/cohort-classifier'
import { agentKindSchema } from '../../../../shared/telemetry/schemas/telemetry-property-schemas'
import { addNodePtyRecoveryHint } from '../../../daemon/pty-subprocess/node-pty-error-hints'
import { restoreProvisionalPtySize, type PtySpawnSizeSeed } from './spawn-options-assembly'
import { clearProviderPtyState } from '../provider/state-cleanup'
import { LocalPtyProviderChangedError } from '../provider/local-startup-promises'

type PtySpawnExecuteState = {
  deps: { runtime?: OrcaRuntimeService }
  isClaudeLaunch: boolean
  effectiveSessionAppId: string | undefined
  provisionalPtySize: PtySpawnSizeSeed | undefined
  preparedProvisionalExecutionContext: boolean
  pendingRegistrationPtyId: string | null
  pendingRegistrationClaim?: PtyRegistrationClaim
  rejectedRegistrationCandidate: PtySpawnResult | null
}

export function cancelRegistration(ctx: PtySpawnExecuteState): void {
  if (ctx.pendingRegistrationPtyId) {
    ctx.deps.runtime?.cancelPendingPtyRegistration?.(
      ctx.pendingRegistrationPtyId,
      ctx.rejectedRegistrationCandidate?.incarnationId,
      ctx.pendingRegistrationClaim
    )
    ctx.pendingRegistrationPtyId = null
  }
}

export function failPtySpawnExecute(
  ctx: PtySpawnExecuteState,
  err: unknown,
  lane: {
    sessionId: string | undefined
    /** This start owns the new incarnation, including a fresh process using a supplied id. */
    ownsNewSession: boolean
    telemetry: { agent_kind?: unknown } | undefined
    /** This request awaited another request's claimed start, whose own catch records its failure. */
    joinedAnotherStart?: boolean
  }
): Error {
  const runtime = ctx.deps.runtime
  if (
    (lane.ownsNewSession || ctx.preparedProvisionalExecutionContext) &&
    ctx.effectiveSessionAppId
  ) {
    runtime?.preparePtyExecutionContext?.(ctx.effectiveSessionAppId, null, {
      resetIncarnation: true
    })
  }
  cancelRegistration(ctx)
  const spawnError = normalizeNodePtySpawnError(err)
  const exitedBeforeSpawnReply = ctx.rejectedRegistrationCandidate?.exitedBeforeSpawnReply === true
  // Preparation for an unaccepted new incarnation must not leak into a later start.
  if (lane.ownsNewSession && lane.sessionId !== undefined) {
    clearProviderPtyState(lane.sessionId)
  }
  // Restore the pre-start grid after teardown, which also clears its provisional cache entry.
  restoreProvisionalPtySize(ctx, { exitedBeforeSpawnReply })
  // Attribute validated agent identity; telemetry never receives raw provider errors.
  const threadedKind =
    lane.telemetry?.agent_kind !== undefined
      ? agentKindSchema.safeParse(lane.telemetry.agent_kind)
      : null
  const agentKind = threadedKind?.success
    ? threadedKind.data
    : ctx.isClaudeLaunch
      ? ('claude-code' as const)
      : null
  if (agentKind && !lane.joinedAnotherStart && !(err instanceof LocalPtyProviderChangedError)) {
    track('agent_error', {
      agent_kind: agentKind,
      error_class: classifyError(spawnError).error_class,
      ...getCohortAtEmit()
    })
  }
  return spawnError
}

function normalizeNodePtySpawnError(err: unknown): Error {
  const rawMessage = err instanceof Error ? err.message : String(err)
  const hintedMessage = addNodePtyRecoveryHint(rawMessage)
  if (hintedMessage === rawMessage && err instanceof Error) {
    return err
  }
  if (err instanceof Error) {
    // Mutate only the message to retain stack, name and custom error fields.
    err.message = hintedMessage
    return err
  }
  return new Error(hintedMessage)
}
