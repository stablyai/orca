import { parseAgentSessionOperationTimestamp } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { computeAgentSessionPayloadFingerprint } from '../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import {
  workerCommandReceipt,
  CommandReceiptExistsError
} from '../../agent-session-journal/writing/command-receipt-transaction'

export async function withdrawUnrecordedSend(
  host: Pick<StructuredAgentSessionHost, 'deps' | 'reads'>,
  sessionId: string,
  operationId: string,
  callerKey: string
): Promise<boolean> {
  if (parseAgentSessionOperationTimestamp(operationId) === null) {
    return false
  }
  const answer = await host.reads.sendAnswer(sessionId, operationId)
  if (answer.kind !== 'absent') {
    return answer.kind === 'refused' || answer.kind === 'withdrawn' || answer.kind === 'rejected'
  }
  const { store } = host.deps
  store.requireWritableRecord(sessionId)
  // Compete for the same unique receipt as send. A late admission must roll back its journal write.
  const method = 'agentSession.withdrawUnrecordedSend'
  try {
    await store.commitOperationReceipt(
      workerCommandReceipt(
        { kind: 'global' },
        {
          sessionId,
          operationId,
          callerKey,
          method,
          fingerprint: computeAgentSessionPayloadFingerprint({
            method,
            sessionId,
            fields: { operationId }
          }),
          acceptedAt: host.deps.now?.() ?? Date.now(),
          status: 'rejected',
          rejection: {
            reference: {
              code: 'agent_session_operation_conflict',
              details: { reason: 'operationIdReused' }
            }
          }
        }
      )
    )
    return true
  } catch (error) {
    if (!(error instanceof CommandReceiptExistsError)) {
      throw error
    }
    const { existing } = error.result
    return (
      existing.verdict === 'readable' &&
      existing.receipt.sessionId === sessionId &&
      existing.receipt.status === 'rejected'
    )
  }
}
