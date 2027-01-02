// Commit action receipts with effects so lost replies replay without ledger admission.
// Published cards own rendered text; mutation answers carry none.

import { contextStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-current-work'
import { isSystemMailWithdrawalCaller } from '../../agent-session-journal/writing/mail-withdrawal-receipts'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult,
  AgentSessionQueuedSendReceipt,
  AgentSessionSendResult
} from '../../../../shared/agent-session/agent-session-wire'
import {
  canRequeue,
  type QueuedMessageRow
} from '../../agent-session-journal/queued-messages/queued-message-table'
import {
  QUEUE_BATCH_BLOCK_COPY,
  type AgentSessionQueuedMessageDeleteResult
} from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import {
  QueuedMessageNotConsumableError,
  QueuedMessageNotOwedError
} from '../../agent-session-journal/queued-messages/queued-message-consume-error'
import { refusingNewerOrcaJournal } from '../../agent-session-journal/replay/journal-open-failure'
import {
  submissionOrDraftReceipt,
  type MutationPlan
} from '../operations/structured-agent-session-mutation-plans'
import type { CommandReceiptResult } from '../../agent-session-journal/writing/command-receipt-schema'
import { structuredQueueHold, usageLimitRefusal } from './structured-agent-session-queued-gate'
import * as queuedPick from './structured-agent-session-queued-send-pick'
import { isAgentSessionProviderSwitchReleased } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { refuse } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { admitQueuedMessage } from './structured-agent-session-queued-mail'
import {
  handOverQueuedCard,
  handOverSteersAheadOfSend
} from './structured-agent-session-queued-steer-ahead'
import {
  mutateStructuredAgentSession,
  type StructuredAgentSessionMutationContext
} from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import {
  openForWrite,
  structuredAgentSessionSendBlock
} from '../operations/structured-agent-session-send-preparation'
import type {
  AgentSessionTurnContext,
  TurnOutcome
} from '../operations/structured-agent-session-turns'

function invalid(message: string): {
  ok: false
  refusal: { code: 'agent_session_operation_invalid'; message: string }
} {
  return { ok: false, refusal: { code: 'agent_session_operation_invalid', message } }
}

function queuedReceipt(card: QueuedMessageRow): AgentSessionQueuedSendReceipt {
  return { messageId: card.messageId, position: card.position, state: card.state }
}

function submissionRowReceipt(
  ctx: AgentSessionTurnContext,
  submission: AgentJournalSubmission | undefined
): CommandReceiptResult {
  if (submission?.submittedSequence === undefined) {
    throw new Error('an acknowledged hand-off requires its submission row')
  }
  return {
    kind: 'journal-row',
    epoch: ctx.journal.cursor().epoch,
    sequence: submission.submittedSequence
  }
}

export function mutateQueued<TValue>(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  envelope: AgentSessionMutationEnvelope,
  plan: MutationPlan<TValue>
): Promise<AgentSessionMutationResult<TValue>> {
  return mutateStructuredAgentSession(
    context,
    caller,
    envelope,
    { ...plan, run: (ctx) => refusingNewerOrcaJournal(plan.run(ctx)) },
    openForWrite(context, envelope)
  )
}

type QueuedAction = { envelope: AgentSessionMutationEnvelope; messageId: string }

/** Override FIFO/hold/working policy only, never send/prompt safety gates; link via queuedMessageId. */
export async function sendQueuedStructuredAgentMessage(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  { envelope, ...fields }: QueuedAction & { expectedBodyFingerprint?: string; retry?: true }
): Promise<AgentSessionMutationResult<AgentSessionSendResult>> {
  const { messageId, expectedBodyFingerprint } = fields
  const operationId = envelope.clientOperationId
  /** Sending a pick now while a turn runs ends that turn once the card is marked to go next. */
  let interruptTurnId: string | null = null
  const plan: MutationPlan<AgentSessionSendResult> = {
    method: 'agentSession.queuedMessageSend',
    fields,
    conversationWrite: true,
    commandReceipt: {
      ...submissionOrDraftReceipt(messageId),
      unwritten: (value, ctx) =>
        'queued' in value
          ? { kind: 'queued-draft', messageId }
          : submissionRowReceipt(ctx, value.submission)
    },
    run: async (ctx): Promise<TurnOutcome<AgentSessionSendResult>> => {
      // Send-now overrides working/FIFO/stored holds, preserving stronger gates.
      const record = context.deps.store.getRecord(ctx.sessionId)
      const work = await contextStructuredAgentSessionCurrentWork(ctx)
      const hold = structuredQueueHold({ record, work })
      if (!record || hold === 'blocked') {
        return structuredAgentSessionSendBlock(record) ?? invalid('This conversation cannot send.')
      }
      if (hold === 'prompt') {
        return invalid('Answer the pending request before sending this message.')
      }
      const row = await Promise.resolve(ctx.journal.queuedMessages.get(messageId))
      if (!row) {
        return invalid('No queued message by that id.')
      }
      if (row.state === 'withdrawn') {
        return invalid('This queued message was withdrawn.')
      }
      if (row.state === 'dispatched') {
        const submission =
          row.consumedAs === null ? undefined : await ctx.journal.reads.submission(row.consumedAs)
        return submission
          ? { ok: true, value: { clientMessageId: submission.clientMessageId, submission } }
          : invalid('This queued message was already sent.')
      }
      if (expectedBodyFingerprint !== undefined && row.fingerprint !== expectedBodyFingerprint) {
        return invalid(QUEUE_BATCH_BLOCK_COPY.changed)
      }
      // Another device already retried this card. Only an explicit Send now may interrupt.
      if (fields.retry && !canRequeue(row)) {
        return { ok: true, value: { clientMessageId: operationId, queued: queuedReceipt(row) } }
      }
      const picksApply =
        !row.body.command &&
        (context.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased())
      const staged = picksApply ? record.stagedTargetSelection : undefined
      const switched = staged ? { ...row, targetSelection: staged } : row
      // A returned card's Retry follows the staged switch.
      let sent =
        row.state === 'returned' || (hold === 'working' && canRequeue(row)) ? switched : row
      // A usage limit blocks only what would go to the limited provider.
      const limited = queuedPick.queuedCardPicksOtherAgent(record, sent, picksApply)
        ? null
        : await usageLimitRefusal(context, ctx, record)
      if (limited) {
        // Idle only, so following the staged switch never ends a running turn.
        const followsSwitch =
          hold === null &&
          queuedPick.isUnpickedAgentMail(row) &&
          queuedPick.queuedCardPicksOtherAgent(record, switched, picksApply)
        if (!followsSwitch) {
          return limited
        }
        sent = switched
      }
      // Commands cannot steer; enforce idle-only Send even for older clients.
      if (row.body.command && work.working()) {
        return invalid("A command can't be sent while the agent is working.")
      }
      const prepared = await queuedPick.prepareQueuedSendDispatch({
        context,
        caller,
        sessionId: ctx.sessionId,
        record,
        row: sent,
        picksApply,
        work,
        journal: ctx.journal,
        submissionId: operationId
      })
      if (prepared.kind === 'requeue') {
        const operation = {
          kind: 'queue-requeue' as const,
          messageIds: [messageId],
          agent: record.provider,
          chatModel: record.options?.model,
          staged
        }
        await ctx.journal.queuedMessages.requeue(operation, ctx.operationReceipt)
        return {
          ok: true,
          value: {
            clientMessageId: operationId,
            queued: { ...queuedReceipt(row), state: 'waiting' }
          }
        }
      }
      if (prepared.kind === 'refused') {
        return { ok: false, refusal: prepared.refusal }
      }
      if (prepared.kind === 'wait') {
        interruptTurnId = prepared.interruptTurnId
        return {
          ok: true,
          value: { clientMessageId: operationId, queued: queuedReceipt(prepared.card) }
        }
      }
      try {
        const owed = admitQueuedMessage(context.deps, ctx.sessionId, messageId, row.body)
        // A card about to be refused below sends nothing ahead of it.
        if (!owed || owed() === 'owed') {
          await handOverSteersAheadOfSend(context, ctx, record, work, row)
        }
        await handOverQueuedCard(context, ctx, row, {
          clientMessageId: operationId,
          options: prepared.options,
          targetSelection: prepared.targetSelection,
          expect: row.state,
          owed,
          switchesAgent: prepared.switchesAgent,
          receipt: ctx.operationReceipt
        })
      } catch (error) {
        if (error instanceof QueuedMessageNotConsumableError) {
          return invalid('The queued message changed underneath this Send; try again.')
        }
        // Typed reasons, so desktop and phone say what happened: one notice, never this prose.
        if (error instanceof QueuedMessageNotOwedError) {
          if (error.owed === 'unavailable') {
            return {
              ok: false,
              // Not only after a restart, so never the restart's words: refused before admission, so
              // the same Send can be pressed again once the mailbox answers.
              refusal: refuse(
                'execution_owner_reconciling',
                { reason: 'mailOwnerUnconfirmed' },
                "Orca can't confirm this queued mail is still owed to this chat."
              )
            }
          }
          await ctx.journal.queuedMessages.withdraw([messageId], undefined, true)
          return {
            ok: false,
            refusal: refuse(
              'agent_session_operation_invalid',
              { reason: 'continuationSuperseded' },
              'This message no longer applies to this chat, so it was removed.'
            )
          }
        }
        throw error
      }
      const submission = await ctx.journal.reads.submission(operationId)
      if (!submission) {
        throw new Error('agent_session_submission_lost')
      }
      return { ok: true, value: { clientMessageId: operationId, submission } }
    },
    // Replay the receipt’s original handoff, never the card’s newer handoff.
    replay: async (ctx, _outcome, receipt) => {
      if (receipt?.kind === 'queued-draft') {
        const card = await Promise.resolve(ctx.journal.queuedMessages.get(messageId))
        const handedOff = card?.consumedAs
          ? await ctx.journal.reads.submission(card.consumedAs)
          : undefined
        if (handedOff) {
          return { clientMessageId: handedOff.clientMessageId, submission: handedOff }
        }
        return card ? { clientMessageId: operationId, queued: queuedReceipt(card) } : null
      }
      const submission =
        receipt?.kind === 'journal-row' && receipt.epoch === ctx.journal.cursor().epoch
          ? (await ctx.journal.reads.input({ kind: 'submission-at', sequence: receipt.sequence }))
              .submission
          : undefined
      return submission?.queuedMessageId === messageId
        ? { clientMessageId: submission.clientMessageId, submission }
        : null
    }
  }
  const result = await mutateQueued(context, caller, envelope, plan)
  // Outside the lane, once the card is marked: the turn's end is written on that lane.
  queuedPick.interruptTurnForPick(context, envelope.sessionId, result.ok ? interruptTurnId : null)
  return result
}

/** Discard with no text in the reply; published removal is the client’s outcome. */
export function deleteQueuedStructuredAgentMessage(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  { envelope, ...fields }: QueuedAction & { expectedBodyFingerprint?: string }
): Promise<AgentSessionMutationResult<AgentSessionQueuedMessageDeleteResult>> {
  const { messageId, expectedBodyFingerprint } = fields
  const plan: MutationPlan<AgentSessionQueuedMessageDeleteResult> = {
    method: 'agentSession.queuedMessageDelete',
    fields,
    conversationWrite: true,
    commandReceipt: {
      result: () => ({ kind: 'queued-draft', messageId }),
      binding: { at: 'last', answer: { kind: 'queued-draft', messageId } },
      unwritten: (value) =>
        value.deleted
          ? null
          : {
              kind: 'no-op',
              outcome: { kind: 'queue-delete', messageId, disposition: value.disposition }
            }
    },
    run: async (ctx): Promise<TurnOutcome<AgentSessionQueuedMessageDeleteResult>> => {
      const row = await Promise.resolve(ctx.journal.queuedMessages.get(messageId))
      const skipped = queuedDeleteSkipDisposition(row, expectedBodyFingerprint)
      if (skipped) {
        return { ok: true, value: { deleted: false, messageId, disposition: skipped } }
      }
      // Withdrawal commits wake delivery; removing a returned head can unblock later cards.
      const withdrawn = await ctx.journal.queuedMessages.withdraw(
        [messageId],
        ctx.operationReceipt,
        isSystemMailWithdrawalCaller(caller.callerKey, envelope.sessionId),
        expectedBodyFingerprint
      )
      if (withdrawn.length > 0) {
        return { ok: true, value: { deleted: true, messageId } }
      }
      const latest = await Promise.resolve(ctx.journal.queuedMessages.get(messageId))
      return {
        ok: true,
        value: {
          deleted: false,
          messageId,
          disposition:
            queuedDeleteSkipDisposition(latest, expectedBodyFingerprint) ??
            (expectedBodyFingerprint !== undefined ? 'changed' : 'withdrawn')
        }
      }
    },
    // Receipt survives tombstone pruning.
    replay: (_ctx, _outcome, receipt) => {
      if (receipt?.kind === 'no-op' && receipt.outcome.kind === 'queue-delete') {
        return { deleted: false, messageId, disposition: receipt.outcome.disposition }
      }
      return receipt?.kind === 'queued-draft' ? { deleted: true, messageId } : null
    }
  }
  return mutateQueued(context, caller, envelope, plan)
}

function queuedDeleteSkipDisposition(
  row: QueuedMessageRow | null,
  expectedBodyFingerprint?: string
): Extract<AgentSessionQueuedMessageDeleteResult, { deleted: false }>['disposition'] | null {
  if (!row) {
    return 'missing'
  }
  if (row.state === 'dispatched') {
    return 'dispatched'
  }
  if (row.state === 'withdrawn') {
    return 'withdrawn'
  }
  if (expectedBodyFingerprint !== undefined && row.fingerprint !== expectedBodyFingerprint) {
    return 'changed'
  }
  return null
}
