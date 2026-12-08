import {
  refusedStructuredAgentSessionStart as failedStart,
  recordStructuredAgentSessionStartFailure
} from './structured-agent-session-start-failure-row'
import { structuredAgentSessionStartFailure } from './structured-agent-session-failure-text'
import { structuredAgentSessionFailureWordsContext } from '../operations/structured-agent-session-send-preparation'
import type { StructuredAgentSessionAttachContext } from '../acquisition/structured-agent-session-attach-context'
import type { StructuredAgentSessionResumeOutcome } from './structured-agent-session-agent-start'
import type { StructuredAgentSessionProviderChildIdentity } from '../host/structured-agent-session-host-types'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import {
  instructionRecoveryOutcomeUnknown,
  settleInstructionRecoveryFailure
} from './structured-agent-session-instruction-recovery'

type FailedStart = Extract<StructuredAgentSessionResumeOutcome, { ok: false }>
type FailedStartKey = {
  generation: string | null | undefined
  startedFor: string | undefined
  attemptId: string
}

/** Queues a failed start's row; callers wake without waiting for it, so their work follows it.
 *  Instruction recovery instead holds the send (`held`) until the failure is durable, and its
 *  outcome is unknown if the start is stopped during that write. */
export function recordFailedStructuredAgentSessionStart(
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  settled: FailedStart,
  key: FailedStartKey,
  start: { children: readonly StructuredAgentSessionProviderChildIdentity[]; signal: AbortSignal }
): { recorded: Promise<void>; held?: Promise<StructuredAgentSessionResumeOutcome> } {
  const write = () => recordStructuredAgentSessionFlightFailure(context, sessionId, settled, key)
  if (settled.failure?.instructionRecovery) {
    const settling = settleInstructionRecoveryFailure(
      context,
      sessionId,
      key.startedFor,
      start.children,
      write,
      settled.failure
    )
    const held = waitForPromiseWithSignal(settling, start.signal)
      .catch(instructionRecoveryOutcomeUnknown)
      .then((answer) => answer ?? settled)
    return { recorded: settling.then(() => {}), held }
  }
  const recorded = context.serialize(sessionId, write).catch((error: unknown) =>
    context.deps.logger.warn('recording a failed start did not finish', {
      scope: 'agent-start',
      sessionId,
      error
    })
  )
  return { recorded }
}

async function recordStructuredAgentSessionFlightFailure(
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  settled: FailedStart,
  key: FailedStartKey
): Promise<void> {
  const session = context.sessions.get(sessionId)
  if (!session) {
    return
  }
  const record = context.deps.store.getRecord(sessionId)
  const failure = failedStart(record, settled)
  await recordStructuredAgentSessionStartFailure(
    { journal: session.journal, fence: record?.lease.runtimeFence ?? 0 },
    {
      startKey: key.generation ?? failure.startKey ?? key.startedFor ?? key.attemptId,
      ...structuredAgentSessionStartFailure(
        failure.cause,
        structuredAgentSessionFailureWordsContext(record)
      )
    },
    key.startedFor ?? null
  )
}
