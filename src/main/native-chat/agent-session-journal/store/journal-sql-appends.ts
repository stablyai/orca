import { isDeepStrictEqual } from 'node:util'
import { agentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import type { QueueResumeCauses } from '../queued-messages/journal-domain-queue-reads'
import type {
  AgentJournalCursor,
  AgentJournalItemIdentity
} from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type {
  JournalQueueReopenCause,
  JournalReopenFloor
} from '../queued-messages/queued-message-pause-marks'
import type {
  JournalStopAcceptance,
  JournalAppendResult,
  JournalLateDispatchInput,
  JournalShutdownCutInput,
  JournalCommandSettlementInput,
  JournalCommandOpenInput,
  JournalHandoverInput,
  JournalItemAppendInput,
  JournalItemAppendOptions,
  JournalLifecycleBatchInput,
  JournalStaleSettlementInput,
  JournalDeadGenerationSettlementInput,
  JournalPromptMutationInput,
  JournalPromptDeliveredInput,
  JournalUnheldTurnsSettlementInput,
  JournalStartFailureSettlementInput,
  JournalSubmissionConsume,
  JournalSubmissionInput,
  JournalTombstoneInput,
  ResolveDispatchInput,
  JournalCommandOpenResult
} from '../journal-store-contracts'
import type { JournalStopEvent } from '../durable-rows/journal-row-schema'
import type { JournalSqlReads } from '../journal-sql-reads'
import type { JournalSqlStoreOperation, JournalSqlStorePrepare } from './journal-sql-store'
import type { JournalWriterCommit } from '../writing/journal-writer-changes'
import { isAssistantOutputWrite } from '../writing/journal-writer-command'
import type { JournalOperationReceipt } from '../writing/journal-row-writer'
import type { JournalWriterStep, JournalStepsResult } from '../writing/journal-writer-step'
import type { StoppedHistoryDelivery } from '#shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import type { JournalWriterSettled } from '../journal-sql-failure'
import { restoreJournalSqlFailure } from '../journal-sql-failure'
import { claimJournalAutomaticSubmission } from '../submissions/journal-sql-automatic-submission'
import type {
  JournalAutomaticAdmit,
  JournalAutomaticSelection
} from '../journal-automatic-submission'
import type { AgentMessageSource } from '#shared/agent-session/journal/agent-session-message-source'
import type { QueuedMessageOwed } from '../queued-messages/queued-message-consume-error'
import type { AgentSessionRewindRecord } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { JournalRewindCut } from '../rewind/journal-domain-rewind-cut'
import type { AgentSessionQueueBatch } from '#shared/agent-session/requests/agent-session-queued-message-wire'
import type { JournalCurrentWorkAuthority } from '../status/journal-observer-read'

/**
 * The in-memory journal's append surface, each method one writer command with the same answer.
 * The writer plans every row at its write position, so nothing here reads the chat first.
 */
export abstract class SqlJournalAppends {
  abstract readonly reads: JournalSqlReads
  abstract reopenFloor(): JournalReopenFloor | null
  private outputOnly?: symbol

  /** A restart can tolerate more text on the same turn, even while it waits for COMMIT. */
  watchAssistantOutput(): () => boolean {
    const token = (this.outputOnly ??= Symbol())
    return () => this.outputOnly === token
  }

  write(
    operation: JournalSqlStoreOperation,
    prepare?: JournalSqlStorePrepare
  ): Promise<JournalWriterCommit> {
    if (this.outputOnly && !isAssistantOutputWrite(operation)) {
      this.outputOnly = undefined
    }
    return this.writeCommand(operation, prepare)
  }

  protected abstract writeCommand(
    operation: JournalSqlStoreOperation,
    prepare?: JournalSqlStorePrepare
  ): Promise<JournalWriterCommit>

  completeRewind(
    rewind: AgentSessionRewindRecord,
    fence: number,
    expectedCut: JournalRewindCut | null,
    receipt: JournalOperationReceipt
  ): Promise<AgentJournalCursor> {
    return this.answerOf(
      this.write({ kind: 'rewind-cut', rewind, fence, expectedCut }, receipted(receipt))
    )
  }

  appendItem(
    identity: AgentJournalItemIdentity,
    body: JournalItemAppendInput['body'],
    options: JournalItemAppendOptions,
    receipt?: JournalOperationReceipt
  ): Promise<JournalAppendResult> {
    return this.answerOf(this.write({ kind: 'item', identity, body, options }, receipted(receipt)))
  }

  appendClaimingAttachments(
    identity: AgentJournalItemIdentity,
    body: AgentJournalMessageItem,
    options: JournalItemAppendOptions
  ): Promise<JournalAppendResult> {
    return this.answerOf(this.write({ kind: 'item-claiming', identity, body, options }))
  }

  appendTombstone(
    identity: AgentJournalItemIdentity,
    { fence }: JournalTombstoneInput,
    receipt?: JournalOperationReceipt
  ): Promise<AgentJournalCursor> {
    return this.answerOf(this.write({ kind: 'tombstone', identity, fence }, receipted(receipt)))
  }

  withdrawGoalObjective(
    identity: AgentJournalItemIdentity,
    { fence }: JournalTombstoneInput
  ): Promise<AgentJournalCursor> {
    return this.answerOf(this.write({ kind: 'goal-withdraw', identity, fence }))
  }

  appendLifecycleBatch(input: JournalLifecycleBatchInput): Promise<AgentJournalCursor> {
    return this.answerOf(this.write({ kind: 'lifecycle', input }))
  }

  settleTakenStop(turnId: string, fence: number, completedAt: number): Promise<boolean> {
    return this.answerOf(
      this.write({
        kind: 'lifecycle',
        input: { settlementId: `stop-settled:${turnId}`, fence, mutations: [] },
        takenStop: { turnId, completedAt }
      })
    )
  }

  appendSteps(
    steps: readonly JournalWriterStep[],
    beforeRun?: () => boolean
  ): Promise<JournalStepsResult> {
    const operation: Extract<JournalSqlStoreOperation, { kind: 'steps' }> = { kind: 'steps', steps }
    return this.answerOf(
      this.write(operation, () => {
        operation.dropped = beforeRun?.() === false
        return {}
      })
    )
  }

  settleStaleState(input: JournalStaleSettlementInput): Promise<number> {
    return this.answerOf(this.write({ kind: 'stale-settle', input }))
  }

  settleDeadGeneration(input: JournalDeadGenerationSettlementInput): Promise<number> {
    return this.answerOf(this.write({ kind: 'dead-generation-settle', input }))
  }

  settleUnheldTurns(input: JournalUnheldTurnsSettlementInput): Promise<void> {
    return this.answerOf(this.write({ kind: 'unheld-turns-settle', input }))
  }

  settleStartFailure(input: JournalStartFailureSettlementInput): Promise<void> {
    return this.answerOf(this.write({ kind: 'start-failure-settle', input }))
  }

  mutatePrompt(
    input: JournalPromptMutationInput,
    receipt?: JournalOperationReceipt
  ): Promise<JournalAppendResult> {
    return this.answerOf(this.write({ kind: 'prompt-mutate', input }, receipted(receipt)))
  }

  markPromptsDelivered(input: JournalPromptDeliveredInput): Promise<unknown> {
    return this.answerOf(this.write({ kind: 'prompt-mutate', input }))
  }

  /** Capture the external handover decision on this chat's lane before writer admission. */
  appendSubmission(
    input: JournalSubmissionInput,
    consume?: JournalSubmissionConsume,
    receipt?: JournalOperationReceipt,
    admitting?: () => void
  ): Promise<AgentJournalCursor> {
    const owed = consume?.owed
    let selection: (Omit<JournalSubmissionConsume, 'owed'> & { owed?: true }) | undefined
    if (consume) {
      const { owed: _asked, ...rest } = consume
      selection = { ...rest, ...(owed ? { owed: true as const } : {}) }
    }
    return this.answerOf(
      this.write(
        { kind: 'submission', input, ...(selection ? { consume: selection } : {}) },
        () => {
          admitting?.()
          return {
            ...(owed ? { facts: { owed: owed() } } : {}),
            ...(receipt ? { receipt } : {})
          }
        }
      )
    )
  }

  claimAutomaticSubmission(
    input: { clientMessageId: string; fence: number },
    capture: () => JournalAutomaticSelection | Promise<JournalAutomaticSelection>,
    owed: (source: AgentMessageSource) => QueuedMessageOwed,
    receipt?: JournalOperationReceipt,
    admit?: JournalAutomaticAdmit,
    owedWork?: () => Promise<boolean>
  ) {
    return claimJournalAutomaticSubmission(this, input, capture, owed, receipt, admit, owedWork)
  }

  appendQueueBatch(
    batch: AgentSessionQueueBatch,
    clientMessageId: string,
    fence: number,
    capture: () => JournalCurrentWorkAuthority,
    receipt?: JournalOperationReceipt,
    picksApply = false
  ): Promise<AgentJournalCursor> {
    const operation = { kind: 'queue-batch' as const, batch, clientMessageId, fence }
    return this.answerOf(
      this.write(picksApply ? { ...operation, picksApply: true } : operation, () => ({
        facts: { send: capture() },
        receipt
      }))
    )
  }

  resolveDispatch(
    input: ResolveDispatchInput,
    receipt?: JournalOperationReceipt
  ): Promise<AgentJournalCursor | null> {
    return this.answerOf(this.write({ kind: 'dispatch', input }, receipted(receipt)))
  }

  appendStopEvent(event: Omit<JournalStopEvent, 'at'>, fence: number): Promise<AgentJournalCursor> {
    return this.answerOf(this.write({ kind: 'stop', event, fence }))
  }

  /** Withdraw held sends and write the Stop atomically; the live turn is the host's answer now. */
  acceptStop(
    input: {
      event: Omit<JournalStopEvent, 'at'>
      fence: number
      liveTurnId: string | null
      coversConnectorFollowUps?: true
    },
    receipt?: JournalOperationReceipt
  ): Promise<JournalStopAcceptance> {
    return this.answerOf(this.write({ kind: 'stop-accept', ...input }, receipted(receipt)))
  }

  /** Return the physical handover position and fence only when this receipt newly accepts the send. */
  settleLateDispatch(
    input: JournalLateDispatchInput
  ): Promise<(AgentJournalCursor & { fence?: number }) | undefined> {
    return this.answerOf(this.write({ kind: 'late-dispatch', input }))
  }

  async appendShutdownCut(input: JournalShutdownCutInput): Promise<void> {
    await this.write({ kind: 'shutdown-cut', input })
  }

  async prepareHandover(
    input: JournalHandoverInput
  ): Promise<{ carried: StoppedHistoryDelivery | null; personal: boolean }> {
    const { value } = await this.write({ kind: 'handover', input })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handover returns the delivery and admission from the same dispatch read.
    return value as { carried: StoppedHistoryDelivery | null; personal: boolean }
  }

  async openCommand(input: JournalCommandOpenInput): Promise<JournalCommandOpenResult> {
    const { value } = await this.write({ kind: 'command-open', input })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: command-open returns its typed settled result from the writer dispatcher.
    const result = value as JournalWriterSettled<JournalCommandOpenResult>
    if ('failure' in result) {
      throw restoreJournalSqlFailure(result.failure)
    }
    return result.value
  }

  async settleCommand(input: JournalCommandSettlementInput): Promise<void> {
    const { value } = await this.write({ kind: 'command-settle', input })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: command-settle returns its typed settled result from the writer dispatcher.
    const result = value as JournalWriterSettled
    if ('failure' in result) {
      throw restoreJournalSqlFailure(result.failure)
    }
  }

  turnWasRemoved(turnId: string): Promise<boolean> {
    return this.reads.turnWasRemoved(turnId)
  }

  async queueResumeCauses(): Promise<QueueResumeCauses> {
    const result = await this.reads.queue({
      kind: 'resume-causes',
      facts: { reopenFloor: this.reopenFloor() }
    })
    if (result.kind !== 'resume-causes') {
      throw new Error('Expected queue resume causes')
    }
    return result.causes
  }

  appendQueueResume(
    fence: number,
    expected: QueueResumeCauses,
    receipt?: JournalOperationReceipt
  ): Promise<AgentJournalCursor> {
    return this.answerOf(
      this.write({ kind: 'queue-resume', fence }, async () => {
        // This lane stays held through commit. A later failure will follow the lift.
        if (!isDeepStrictEqual(expected, await this.queueResumeCauses())) {
          throw agentSessionRefusalError(
            'agent_session_operation_invalid',
            { reason: 'continuationSuperseded' },
            'This chat has moved on. Check the latest messages before continuing.'
          )
        }
        return { receipt }
      })
    )
  }

  appendQueueReopen(
    fence: number,
    cause: JournalQueueReopenCause,
    since?: number
  ): Promise<AgentJournalCursor> {
    return this.answerOf(this.write({ kind: 'queue-reopen', fence, since, cause }))
  }

  /** The writer answers each command with the value its in-memory procedure returns. */
  protected async answerOf<T>(commit: Promise<JournalWriterCommit>): Promise<T> {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the writer runs the named command's own procedure and returns its value unchanged.
    return (await commit).value as T
  }
}

function receipted(
  receipt: JournalOperationReceipt | undefined
): JournalSqlStorePrepare | undefined {
  return receipt && (() => ({ receipt }))
}
