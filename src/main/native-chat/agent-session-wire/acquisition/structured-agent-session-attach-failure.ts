import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { keptProviderRelayUnreachableErrorWithin } from '../../../provider-relay/provider-relay-kept-rebind'
import { providerRelayPlacementLogFields } from '../../../provider-relay/provider-relay-placed-records'
import type { AttachFlowInput } from './structured-agent-session-attach-flow'
import '../providers/structured-agent-session-adapter'
import {
  AgentSessionAcquisitionExitUnprovenError,
  AgentSessionAcquisitionRootExitObservedError
} from './structured-agent-session-acquisition-errors'
import { rethrowAfterAgentSessionAcquisitionCleanup } from '../termination/structured-agent-session-provider-exit-proof'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import type { StructuredAgentSessionAttachContext } from './structured-agent-session-attach-context'
import type { StructuredAgentSessionStopVerdict } from '../host/structured-agent-session-host-types'
import { endProviderChild } from '../host/structured-agent-session-provider-child'
import {
  failedAcquisitionSettlement,
  type FailedAcquisitionWording
} from './structured-agent-session-failed-create-refusal'

/** Ends a launch whose reservation or acquisition failed, then settles that reservation unless the
 *  unsupported-reservation path already did. */
export async function settleAcquisitionFailure(
  input: AttachFlowInput,
  record: AgentSessionRecord,
  error: unknown,
  wording: FailedAcquisitionWording,
  options: { reservationSettled: boolean }
): Promise<void> {
  const spawnToken = record.lease.reservedSpawnToken
  if (!spawnToken) {
    return
  }
  // Before settling, which can fail: what this launch was given ends with it either way.
  input.onLaunchFailed?.(record.lease.runtimeFence)
  if (options.reservationSettled) {
    return
  }
  try {
    await input.store.settleFailedAcquisition({
      sessionId: input.params.envelope.sessionId,
      fence: record.lease.runtimeFence,
      spawnToken,
      callerKey: input.callerKey,
      operationId: input.params.envelope.clientOperationId,
      ...failedAcquisitionSettlement(error, wording),
      now: input.now()
    })
  } catch (settlementError) {
    throw new AggregateError(
      [error, settlementError],
      'agent session acquisition failure settlement failed'
    )
  }
}

export async function settlePostAcquisitionAttachFailure(
  input: AttachFlowInput,
  record: AgentSessionRecord,
  cause: unknown
): Promise<never> {
  let cleanupError: unknown = cause
  let exitProof: 'exit-proven' | 'root-exit-observed' | 'kill-delivered' | 'unproven' = 'unproven'
  try {
    await rethrowAfterAgentSessionAcquisitionCleanup(input.adapter, record.sessionId, cause)
  } catch (error) {
    cleanupError = error
    exitProof =
      error instanceof AgentSessionAcquisitionExitUnprovenError
        ? 'unproven'
        : error instanceof AgentSessionAcquisitionRootExitObservedError
          ? error.deathEvidenceKind === 'kill-delivered'
            ? 'kill-delivered'
            : 'root-exit-observed'
          : 'exit-proven'
  }
  input.onLaunchFailed?.(record.lease.runtimeFence)
  input.onAcquisitionReleased?.(cause, {
    rootGone: exitProof !== 'unproven',
    ...(exitProof === 'kill-delivered' ? { deathEvidenceKind: exitProof } : {})
  })
  try {
    await input.store.settleFailedPostAcquisitionAttachment({
      sessionId: record.sessionId,
      fence: record.lease.runtimeFence,
      spawnToken: record.lease.reservedSpawnToken ?? '',
      callerKey: input.callerKey,
      operationId: input.params.envelope.clientOperationId,
      outcome: {
        status: 'failed',
        code: 'agent_session_operation_invalid',
        details: { reason: 'attachFailed' },
        message: cause instanceof Error ? cause.message : String(cause)
      },
      exitProof,
      now: input.now()
    })
  } catch (settlementError) {
    throw new AggregateError(
      [cleanupError, settlementError],
      'agent session post-acquisition attachment failure settlement failed'
    )
  }
  throw cleanupError
}

/** How an attach tells the host its launch ended before it was attached. */
export function structuredAgentSessionAttachEnds(
  context: StructuredAgentSessionAttachContext,
  sessionId: string
): Pick<AttachFlowInput, 'onAcquisitionReleased' | 'onLaunchFailed'> {
  return {
    onAcquisitionReleased: (cause, verdict) =>
      endStructuredAgentSessionReleasedChild(context, sessionId, cause, verdict),
    onLaunchFailed: (fence) => context.deps.onLaunchEnded?.({ sessionId, fence })
  }
}

function endStructuredAgentSessionReleasedChild(
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  cause: unknown,
  verdict: StructuredAgentSessionStopVerdict
): void {
  const session = context.sessions.get(sessionId)
  const child = session?.child
  if (child) {
    context.runtimeState.startupAttempts.childEnded(sessionId, child, { byOrca: true })
  }
  if (
    !session ||
    !child ||
    !endProviderChild(session, {
      generation: child.generation,
      fence: child.fence,
      cause: 'attach-failed',
      reason: cause instanceof Error ? cause.message : String(cause),
      // Host attach faults are not provider failures.
      failure: agentSessionFailureFact('hostFault'),
      duringStartup: child.phase === 'starting',
      ...verdict
    })
  ) {
    return
  }
  context.runtimeState.currentEventSink(sessionId)?.close()
  context.runtimeState.discardEventSink(sessionId)
  context.publishStatus?.(sessionId)
  // Re-derive reader/queue state after releasing the live acquisition.
  context.generationEnded?.(sessionId)
}

export async function settleUnsupportedReservation(
  input: AttachFlowInput,
  record: AgentSessionRecord
): Promise<void> {
  const spawnToken = record.lease.reservedSpawnToken
  if (!spawnToken) {
    return
  }
  try {
    await input.store.settleFailedAcquisition({
      sessionId: record.sessionId,
      fence: record.lease.runtimeFence,
      spawnToken,
      callerKey: input.callerKey,
      operationId: input.params.envelope.clientOperationId,
      outcome: {
        status: 'failed',
        code: 'structured_agent_session_unsupported',
        details: { reason: 'hostUnsupported' },
        message: 'Structured session support changed before the provider could start.'
      },
      exitProof: 'processless',
      now: input.now()
    })
  } catch (error) {
    throw new AggregateError([error], 'agent session unsupported reservation settlement failed')
  }
}

export function warnFailedProviderStart(
  logger: AttachFlowInput['logger'],
  sessionId: string,
  record: AgentSessionRecord | null,
  error: unknown,
  logNonRelayFailure: boolean
): void {
  const unreachable = keptProviderRelayUnreachableErrorWithin(error)
  if (!logNonRelayFailure && !unreachable) {
    return
  }
  const owner = unreachable
    ? (unreachable.owner ??
      (unreachable.chatKey === sessionId ? providerRelayPlacementLogFields(record) : {}))
    : {}
  logger.warn('starting the provider failed', {
    scope: 'provider-start',
    sessionId,
    error,
    ...owner
  })
}
