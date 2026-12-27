import { parseAgentSessionOperationTimestamp } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  agentSessionLedgerRefusal,
  refuseUnlessWriterAdmitted
} from '../../../../shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import {
  agentSessionRefusalFromReference,
  isAgentSessionRefusalError
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { journalOpenRefusal } from '../../agent-session-journal/replay/journal-open-failure'
import type { AgentSessionOperationOutcome } from '../../../../shared/agent-session/lifecycle/operations/agent-session-operation-ledger'
import type { AgentSessionMutationResult } from '../../../../shared/agent-session/agent-session-wire'
import {
  commandReceiptScope,
  type CommandReceipt
} from '../../agent-session-journal/writing/command-receipt-schema'
import type { ExistingCommandReceipt } from '../../agent-session-journal/writing/command-receipt-table'
import { CommandReceiptExistsError } from '../../agent-session-journal/writing/command-receipt-transaction'
import {
  AGENT_SESSION_NOT_ATTACHED,
  refuseAgentSessionMutation
} from './structured-agent-session-mutation-refusals'
import type { AgentSessionMutationRequest } from './structured-agent-session-mutation-admission'
import type { MutationCommandReceipt } from './structured-agent-session-mutation-plans'
import {
  mutationTurnContext,
  mutationReplayContext
} from './structured-agent-session-mutation-turn-context'
import { runCommandReceiptMutation } from './structured-agent-session-command-receipt'
import {
  agentSessionOperationOutcomeUnknown,
  resolveAsyncAgentSessionReplayOutcome
} from './structured-agent-session-replay-outcome'

/** Commit command acceptance with its effect, without a separate ledger reservation. */
export async function admitCommandReceiptMutation<TValue>(
  request: AgentSessionMutationRequest<TValue>,
  hostFingerprint: string,
  commandReceipt: MutationCommandReceipt<TValue>
): Promise<AgentSessionMutationResult<TValue>> {
  const { store, envelope, plan, callerKey } = request
  if (parseAgentSessionOperationTimestamp(envelope.clientOperationId) === null) {
    return refuseAgentSessionMutation(
      agentSessionLedgerRefusal(envelope, {
        decision: 'refused',
        code: 'agent_session_operation_invalid',
        details: { reason: 'operationIdInvalid' }
      })
    )
  }
  if (store.selectWritableRecord(envelope.sessionId).kind === 'missing') {
    return refuseAgentSessionMutation(AGENT_SESSION_NOT_ATTACHED)
  }
  let read
  try {
    read = await store.readCommandReceipt(
      commandReceiptScope(callerKey, plan.operationIdScope),
      envelope.clientOperationId
    )
  } catch (error) {
    request.logger.warn('reading a command receipt failed', {
      scope: 'command-receipt-read',
      sessionId: envelope.sessionId,
      operationId: envelope.clientOperationId,
      error
    })
    const refusal = journalOpenRefusal(error)
    return refusal.details?.reason === 'journalStorageFull'
      ? refuseAgentSessionMutation(refusal)
      : unknown(request)
  }
  if (read.verdict !== 'absent') {
    return answerCommandReceipt(request, hostFingerprint, read)
  }
  if (commandReceipt.replayOnly) {
    return refuseAgentSessionMutation(
      agentSessionLedgerRefusal(envelope, {
        decision: 'refused',
        code: 'agent_session_operation_invalid',
        details: { reason: 'receiptMissing' }
      })
    )
  }
  store.requireWritableRecord(envelope.sessionId)
  const prepared = await request.prepareSession?.(
    'admit',
    store.getConversation(envelope.sessionId)!
  )
  if (prepared && !prepared.ok) {
    return prepared
  }
  const journal = request.journal()
  if (!journal || store.selectWritableRecord(envelope.sessionId).kind === 'missing') {
    return refuseAgentSessionMutation(AGENT_SESSION_NOT_ATTACHED)
  }
  const current = store.requireWritableRecord(envelope.sessionId)
  // Journal fences protect conversation writes; provider effects also require the lease.
  const leaseRefusal = plan.conversationWrite ? null : refuseUnlessWriterAdmitted(current.lease)
  if (leaseRefusal) {
    return refuseAgentSessionMutation(leaseRefusal)
  }
  const context = mutationTurnContext(request, journal, current)
  try {
    const outcome = await runCommandReceiptMutation({
      store,
      operationCallerKey: callerKey,
      fingerprint: hostFingerprint,
      wakeDelivery: request.wakeDelivery,
      envelope,
      plan,
      commandReceipt,
      context
    })
    if ('committedReceipt' in outcome) {
      // oxlint-disable-next-line typescript/return-await -- replay refusals propagate here as at the other answerCommandReceipt calls
      return answerCommandReceipt(request, hostFingerprint, {
        verdict: 'readable',
        receipt: outcome.committedReceipt
      })
    }
    return outcome.ok
      ? {
          ok: true,
          replayed: false,
          fence: context.fence,
          cursor: await journal.reads.cursor(),
          value: outcome.value
        }
      : refuseAgentSessionMutation(outcome.refusal)
  } catch (error) {
    if (error instanceof CommandReceiptExistsError) {
      return answerCommandReceipt(request, hostFingerprint, error.result.existing)
    }
    if (isAgentSessionRefusalError(error)) {
      return refuseAgentSessionMutation(error.refusal)
    }
    throw error
  }
}

async function answerCommandReceipt<TValue>(
  request: AgentSessionMutationRequest<TValue>,
  hostFingerprint: string,
  read: ExistingCommandReceipt
): Promise<AgentSessionMutationResult<TValue>> {
  const { envelope, plan } = request
  if (read.verdict === 'unreadable') {
    return unknown(request)
  }
  const { receipt } = read
  if (receipt.fingerprint !== hostFingerprint) {
    return refuseAgentSessionMutation(
      agentSessionLedgerRefusal(envelope, {
        decision: 'refused',
        code: 'agent_session_operation_conflict',
        details: { reason: 'operationIdReused' }
      })
    )
  }
  if (receipt.status === 'rejected') {
    return refuseAgentSessionMutation(
      agentSessionRefusalFromReference(
        receipt.rejection.reference,
        receipt.rejection.message ?? 'Operation was already refused.'
      )
    )
  }
  const record = request.store.getConversation(envelope.sessionId)
  if (!record) {
    return unknown(request)
  }
  const receiptOnly = plan.commandReceipt?.replayOnly
  if (receiptOnly) {
    const value = receiptOnly(receipt.result)
    if (value === null || !request.readReceiptCursor) {
      return unknown(request)
    }
    try {
      return {
        ok: true,
        replayed: true,
        fence: record.currentFence,
        cursor: await request.readReceiptCursor(),
        value
      }
    } catch {
      return unknown(request)
    }
  }
  const prepared = await request.prepareSession?.('replay', record)
  if (prepared && !prepared.ok) {
    return prepared
  }
  const journal = request.journal()
  const current = request.store.getConversation(envelope.sessionId)
  if (!journal || !current) {
    return unknown(request)
  }
  const context = mutationReplayContext(request, journal, current)
  const outcome = commandReceiptOutcome(receipt)
  const replay = await resolveAsyncAgentSessionReplayOutcome({
    operationId: envelope.clientOperationId,
    outcome,
    reconstruct: () => plan.replay(context, outcome, receipt.result),
    rerunWhenReplayMissing: plan.rerunWhenReplayMissing?.(context),
    recoverUnknownFromDurableState: plan.recoverUnknownFromDurableState
  })
  // Missing results must not undo durable acceptance even if later plans permit missing replays.
  if (replay.decision !== 'replay') {
    return replay.decision === 'refuse'
      ? refuseAgentSessionMutation(replay.refusal)
      : unknown(request)
  }
  return {
    ok: true,
    replayed: true,
    fence: context.fence,
    cursor: await journal.reads.cursor(),
    value: replay.value
  }
}

function commandReceiptOutcome(receipt: CommandReceipt): AgentSessionOperationOutcome {
  return { status: 'succeeded', sessionId: receipt.sessionId }
}

function unknown<TValue>(request: AgentSessionMutationRequest<TValue>) {
  return refuseAgentSessionMutation(
    agentSessionOperationOutcomeUnknown(request.envelope.clientOperationId)
  )
}
