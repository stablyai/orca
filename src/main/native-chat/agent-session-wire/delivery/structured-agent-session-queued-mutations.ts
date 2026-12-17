// Commit action receipts with effects so lost replies replay without ledger admission.
// Published cards own rendered text; mutation answers carry none.

import { randomUUID } from 'node:crypto'
import { createStructuredAgentSessionOperationId } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { contextStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-current-work'
import { isSystemMailWithdrawalCaller } from '../../agent-session-journal/writing/mail-withdrawal-receipts'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type {
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult,
  AgentSessionQueuedSendReceipt,
  AgentSessionSendResult
} from '../../../../shared/agent-session/agent-session-wire'
import type { QueuedMessageRow } from '../../agent-session-journal/queued-messages/queued-message-table'
import type {
  AgentSessionQueuedMessageDeleteResult,
  AgentSessionQueuedMessagesResumeResult
} from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import {
  QueuedMessageNotConsumableError,
  QueuedMessageNotOwedError
} from '../../agent-session-journal/queued-messages/queued-message-consume-error'
import { refusingNewerOrcaJournal } from '../../agent-session-journal/replay/journal-open-failure'
import {
  journalRowReceiptResult,
  type MutationPlan
} from '../operations/structured-agent-session-mutation-plans'
import type { CommandReceiptResult } from '../../agent-session-journal/writing/command-receipt-schema'
import { structuredQueueHold } from './structured-agent-session-queued-gate'
import * as queuedPick from './structured-agent-session-queued-send-pick'
import { refuse } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { admitQueuedMessage } from './structured-agent-session-queued-mail'
import { resumeStructuredQueue } from './structured-agent-session-queued-pause'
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

async function submissionFor(
  ctx: AgentSessionTurnContext,
  clientMessageId: string
): Promise<AgentJournalSubmission | undefined> {
  return ctx.journal.reads.submission(clientMessageId)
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

/** Override FIFO/hold/working policy only, never send/prompt safety gates; link via queuedMessageId. */
export async function sendQueuedStructuredAgentMessage(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: { envelope: AgentSessionMutationEnvelope; messageId: string }
): Promise<AgentSessionMutationResult<AgentSessionSendResult>> {
  const { messageId, envelope } = params
  const operationId = params.envelope.clientOperationId
  /** Sending a pick now while a turn runs ends that turn once the card is marked to go next. */
  let interruptTurnId: string | null = null
  const plan: MutationPlan<AgentSessionSendResult> = {
    method: 'agentSession.queuedMessageSend',
    fields: { messageId },
    conversationWrite: true,
    commandReceipt: {
      result: (row) => journalRowReceiptResult(row, 'submission'),
      binding: { at: 'last', kinds: ['submission'], answer: 'journal-row' },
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
      if (hold === 'blocked') {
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
          row.consumedAs === null ? undefined : await submissionFor(ctx, row.consumedAs)
        return submission
          ? { ok: true, value: { clientMessageId: submission.clientMessageId, submission } }
          : invalid('This queued message was already sent.')
      }
      // Commands cannot steer; enforce idle-only Send even for older clients.
      if (row.body.command && work.working()) {
        return invalid("A command can't be sent while the agent is working.")
      }
      const picksOtherAgent = queuedPick.queuedCardPicksOtherAgent(context, record, row)
      const pickRefusal = picksOtherAgent
        ? await queuedPick.queuedSendPickRefusal(context, caller, ctx.sessionId, row, work)
        : null
      if (pickRefusal) {
        return { ok: false, refusal: pickRefusal }
      }
      if (
        await queuedPick.queuedSendWaits(context, ctx.sessionId, record, work, row, picksOtherAgent)
      ) {
        const card =
          (await ctx.journal.queuedMessages.steerWhenReady(messageId, picksOtherAgent)) ?? row
        interruptTurnId = await queuedPick.turnToInterrupt(ctx.journal, row, picksOtherAgent, work)
        return { ok: true, value: { clientMessageId: operationId, queued: queuedReceipt(card) } }
      }
      const submissionId = operationId
      const released =
        context.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()
      try {
        const handOver = async (
          card: QueuedMessageRow,
          expect: 'waiting' | 'returned',
          clientMessageId: string,
          receipt?: typeof ctx.operationReceipt
        ) => {
          const owed = admitQueuedMessage(context.deps, ctx.sessionId, card.messageId, card.body)
          const options = queuedPick.queuedSendOptions(context, record, card, picksOtherAgent)
          await ctx.journal.appendSubmission(
            {
              clientMessageId,
              origin: 'client',
              payloadFingerprint: card.fingerprint,
              body: card.body,
              ...(options ? { options } : {}),
              ...(released && card.targetSelection
                ? { targetSelection: card.targetSelection }
                : {}),
              fence: ctx.fence,
              handoverRecorded: true
            },
            { messageId: card.messageId, expect, ...(owed && { owed }) },
            receipt
          )
        }
        for (const card of await queuedPick.steersAheadOfSend(context, ctx, record, work, row)) {
          await handOver(card, 'waiting', createStructuredAgentSessionOperationId(randomUUID))
        }
        await handOver(row, row.state, submissionId, ctx.operationReceipt)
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
      const submission = await ctx.journal.reads.submission(submissionId)
      if (!submission) {
        throw new Error('agent_session_submission_lost')
      }
      return { ok: true, value: { clientMessageId: submissionId, submission } }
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
  const result = await mutateQueued(context, caller, params.envelope, plan)
  // Outside the lane, once the card is marked: the turn's end is written on that lane.
  queuedPick.interruptTurnForPick(context, envelope.sessionId, result.ok ? interruptTurnId : null)
  return result
}

/** Discard with no text in the reply; published removal is the client’s outcome. */
export function deleteQueuedStructuredAgentMessage(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: { envelope: AgentSessionMutationEnvelope; messageId: string }
): Promise<AgentSessionMutationResult<AgentSessionQueuedMessageDeleteResult>> {
  const { messageId } = params
  const plan: MutationPlan<AgentSessionQueuedMessageDeleteResult> = {
    method: 'agentSession.queuedMessageDelete',
    fields: { messageId },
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
      if (!row) {
        return { ok: true, value: { deleted: false, messageId, disposition: 'missing' } }
      }
      if (row.state === 'dispatched') {
        return { ok: true, value: { deleted: false, messageId, disposition: 'dispatched' } }
      }
      if (row.state === 'withdrawn') {
        return { ok: true, value: { deleted: false, messageId, disposition: 'withdrawn' } }
      }
      // Withdrawal commits wake delivery; removing a returned head can unblock later cards.
      const withdrawn = await ctx.journal.queuedMessages.withdraw(
        [messageId],
        ctx.operationReceipt,
        isSystemMailWithdrawalCaller(caller.callerKey, params.envelope.sessionId)
      )
      return withdrawn.length > 0
        ? { ok: true, value: { deleted: true, messageId } }
        : { ok: true, value: { deleted: false, messageId, disposition: 'withdrawn' } }
    },
    // Receipt survives tombstone pruning.
    replay: (_ctx, _outcome, receipt) => {
      if (receipt?.kind === 'no-op' && receipt.outcome.kind === 'queue-delete') {
        return { deleted: false, messageId, disposition: receipt.outcome.disposition }
      }
      return receipt?.kind === 'queued-draft' ? { deleted: true, messageId } : null
    }
  }
  return mutateQueued(context, caller, params.envelope, plan)
}

/** Lift queue pauses, preserving per-card holds for explicit Send; no-op when unpaused. */
export function resumeStructuredAgentQueue(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: { envelope: AgentSessionMutationEnvelope }
): Promise<AgentSessionMutationResult<AgentSessionQueuedMessagesResumeResult>> {
  const plan: MutationPlan<AgentSessionQueuedMessagesResumeResult> = {
    method: 'agentSession.queuedMessagesResume',
    fields: {},
    conversationWrite: true,
    commandReceipt: {
      result: (row) => journalRowReceiptResult(row, 'tombstone'),
      binding: { at: 'last', kinds: ['tombstone'], answer: 'journal-row' },
      unwritten: () => ({ kind: 'no-op', outcome: { kind: 'queue-resume', resumed: false } })
    },
    run: async (ctx) => ({
      ok: true,
      value: {
        resumed: await resumeStructuredQueue(ctx.journal, ctx.fence, ctx.operationReceipt)
      }
    }),
    // Replay must not lift a newer pause.
    replay: () => ({ resumed: false })
  }
  return mutateQueued(context, caller, params.envelope, plan)
}
