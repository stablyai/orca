import { randomUUID } from 'node:crypto'
import { createStructuredAgentSessionOperationId } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  journalDomainAdmittedPersonal,
  type QueuedMessageRow
} from '../../agent-session-journal/queued-messages/queued-message-table'
import { queuePauseHolding } from '../../agent-session-journal/queued-messages/queued-message-pause'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { AgentSessionTurnContext } from '../operations/structured-agent-session-turns'
import type { contextStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-current-work'
import { admitQueuedMessage } from './structured-agent-session-queued-mail'
import {
  QueuedMessageAdmissionUnavailableError,
  QueuedMessageNotConsumableError,
  QueuedMessageNotOwedError
} from '../../agent-session-journal/queued-messages/queued-message-consume-error'
import { BotFailureError } from '../../../../shared/bots/bot-failure-copy'
import {
  refuse,
  type AgentSessionWireRefusal
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { canSteerStructuredQueuedMessage } from './structured-agent-session-queued-gate'
import {
  queuedCardPicksOtherAgent,
  queuedSendOptions
} from './structured-agent-session-queued-send-pick'

/** A person's steers still waiting ahead of a card Sent now, such as behind mail the agent has not
 *  read: they were meant for this turn first, so they go just before it. Mail, edited or unsteerable
 *  ones stay, and so does each one a pause holds: a Stop holds only cards queued before it, so a
 *  steer sent after it still goes, as the drain would take it. */
async function steersAheadOfSend(
  context: StructuredAgentSessionMutationContext,
  ctx: Pick<AgentSessionTurnContext, 'sessionId' | 'journal'>,
  record: AgentSessionRecord | null,
  work: Awaited<ReturnType<typeof contextStructuredAgentSessionCurrentWork>>,
  row: QueuedMessageRow,
  picksApply: boolean
): Promise<QueuedMessageRow[]> {
  const { queuedMessages } = ctx.journal
  if (work.activeTurnId() === null) {
    return []
  }
  const pauses = await queuedMessages.pauses()
  const steering = {
    record,
    work,
    child: context.sessions.get(ctx.sessionId)?.child,
    stopping: await context.readStopping(ctx.sessionId),
    adapter: context.deps.adapter
  }
  const ahead: QueuedMessageRow[] = []
  for (const card of await queuedMessages.list()) {
    if (
      card.position < row.position &&
      card.state === 'waiting' &&
      card.holdReason === null &&
      card.deliveryMode === 'steer' &&
      journalDomainAdmittedPersonal(card) &&
      !queuePauseHolding(pauses, card) &&
      card.body.command === undefined &&
      !queuedCardPicksOtherAgent(record, card, picksApply) &&
      canSteerStructuredQueuedMessage(steering, card) &&
      !(await queuedMessages.editHeld(card.messageId))
    ) {
      ahead.push(card)
    }
  }
  return ahead.sort((a, b) => a.position - b.position)
}

/** The options and pick a steer handed over ahead of a Send carries: its own, as the queue reads them. */
function steerAheadHandoverFields(
  context: StructuredAgentSessionMutationContext,
  record: AgentSessionRecord | null,
  card: QueuedMessageRow,
  picksApply: boolean
): { options?: Record<string, string>; targetSelection?: QueuedMessageRow['targetSelection'] } {
  const options = queuedSendOptions(context, record, card, false, picksApply)
  const targetSelection = picksApply ? card.targetSelection : undefined
  return { options, targetSelection }
}

/** Hands each such steer to the agent just before the Sent card, in queue order, and counts those
 *  handed over, so a refusal of the Sent card afterwards can say they went. */
export async function handOverSteersAheadOfSend(
  context: StructuredAgentSessionMutationContext,
  ctx: Pick<AgentSessionTurnContext, 'sessionId' | 'journal' | 'fence'>,
  record: AgentSessionRecord | null,
  work: Awaited<ReturnType<typeof contextStructuredAgentSessionCurrentWork>>,
  row: QueuedMessageRow
): Promise<number> {
  const picksApply =
    context.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()
  let handedOver = 0
  for (const card of await steersAheadOfSend(context, ctx, record, work, row, picksApply)) {
    const fields = steerAheadHandoverFields(context, record, card, picksApply)
    try {
      // Only asked whether it may go: a refusal here records no failure, since the person pressed
      // another card. The drain's own hand-off of this steer still records one.
      await handOverQueuedCard(
        context,
        ctx,
        card,
        'waiting',
        createStructuredAgentSessionOperationId(randomUUID),
        fields,
        undefined,
        true
      )
      handedOver += 1
    } catch (error) {
      // A steer that changed stays out of this Send. Only a person's steers come here, and they
      // carry no owed check, so none of them is ever not owed.
      if (error instanceof QueuedMessageNotConsumableError) {
        continue
      }
      // A steer its guard refuses was not handed over: it stays queued for the drain to hold or
      // retry, and the card the person pressed still goes.
      if (
        error instanceof BotFailureError ||
        error instanceof QueuedMessageAdmissionUnavailableError
      ) {
        continue
      }
      throw error
    }
  }
  return handedOver
}

/** Whether a Send's hand-off of its pressed card was refused rather than broken: it changed, its
 *  mail is no longer owed or can't be confirmed, or its guard turned it down. */
export function isQueuedCardRefusal(error: unknown): boolean {
  return (
    error instanceof QueuedMessageNotConsumableError ||
    error instanceof QueuedMessageNotOwedError ||
    error instanceof BotFailureError ||
    error instanceof QueuedMessageAdmissionUnavailableError
  )
}

/** The pressed card was refused after steers ahead of it were handed over. An older client, which
 *  does not know the reason, falls back to the code's words: that the message was not sent. */
export function earlierQueuedMessagesSentRefusal(): AgentSessionWireRefusal {
  return refuse(
    'agent_session_operation_invalid',
    { reason: 'earlierQueuedMessagesSent' },
    'The earlier queued messages were sent ahead of this Send, but this message was not.'
  )
}

/** A Send's answer when the hand-off of its pressed card threw: the refusal the person is shown, or
 *  undefined when the throw was no refusal and the Send rethrows it. */
export async function queuedCardRefusalAnswer(
  ctx: Pick<AgentSessionTurnContext, 'journal'>,
  messageId: string,
  error: unknown,
  sentAhead: number
): Promise<{ ok: false; refusal: AgentSessionWireRefusal } | undefined> {
  // Steers handed over ahead of it already reached the agent, so whatever refused the pressed
  // card, the notice says they went and this one did not.
  const refusedAfterSteers =
    sentAhead > 0 && isQueuedCardRefusal(error)
      ? { ok: false as const, refusal: earlierQueuedMessagesSentRefusal() }
      : undefined
  if (error instanceof QueuedMessageNotConsumableError) {
    return (
      refusedAfterSteers ?? {
        ok: false,
        refusal: {
          code: 'agent_session_operation_invalid',
          message: 'The queued message changed underneath this Send; try again.'
        }
      }
    )
  }
  // Typed reasons, so desktop and phone say what happened: one notice, never this prose.
  if (error instanceof QueuedMessageNotOwedError) {
    if (error.owed === 'unavailable') {
      return (
        refusedAfterSteers ?? {
          ok: false,
          // Not only after a restart, so never the restart's words: refused before admission, so
          // the same Send can be pressed again once the mailbox answers.
          refusal: refuse(
            'execution_owner_reconciling',
            { reason: 'mailOwnerUnconfirmed' },
            "Orca can't confirm this queued mail is still owed to this chat."
          )
        }
      )
    }
    await ctx.journal.queuedMessages.withdraw([messageId], undefined, true)
    return (
      refusedAfterSteers ?? {
        ok: false,
        refusal: refuse(
          'agent_session_operation_invalid',
          { reason: 'continuationSuperseded' },
          'This message no longer applies to this chat, so it was removed.'
        )
      }
    )
  }
  return refusedAfterSteers
}

/** Asks the pressed card's guard and owed check before any steer goes ahead of it, so a card that
 *  would be refused hands nothing over. Its handover asks again, since either can change between. */
export async function assertQueuedCardSendable(
  context: StructuredAgentSessionMutationContext,
  ctx: Pick<AgentSessionTurnContext, 'sessionId' | 'journal'>,
  card: QueuedMessageRow,
  expect: 'waiting' | 'returned'
): Promise<void> {
  const current = await Promise.resolve(ctx.journal.queuedMessages.get(card.messageId))
  if (current?.state !== expect || current.fingerprint !== card.fingerprint) {
    throw new QueuedMessageNotConsumableError(card.messageId, expect)
  }
  // The owed check is read-only; the guard admitQueuedMessage asks first is not, since the bot
  // group guard records a turn failure when it refuses.
  const owed = admitQueuedMessage(context.deps, ctx.sessionId, card.messageId, card.body)?.()
  if (owed === 'stale' || owed === 'unavailable') {
    throw new QueuedMessageNotOwedError(card.messageId, owed)
  }
}

/** Writes one queued card's hand-off to the agent as a submission, owed mail admitted first.
 *  `quiet`: a refusing guard records no failure. */
export async function handOverQueuedCard(
  context: StructuredAgentSessionMutationContext,
  ctx: Pick<AgentSessionTurnContext, 'sessionId' | 'journal' | 'fence'>,
  card: QueuedMessageRow,
  expect: 'waiting' | 'returned',
  clientMessageId: string,
  fields: {
    options?: Record<string, string>
    targetSelection?: QueuedMessageRow['targetSelection']
  },
  receipt?: Parameters<AgentSessionTurnContext['journal']['appendSubmission']>[2],
  quiet?: true
): Promise<void> {
  const owed = admitQueuedMessage(context.deps, ctx.sessionId, card.messageId, card.body, quiet)
  await ctx.journal.appendSubmission(
    {
      clientMessageId,
      origin: 'client',
      payloadFingerprint: card.fingerprint,
      body: card.body,
      ...(fields.options ? { options: fields.options } : {}),
      ...(fields.targetSelection ? { targetSelection: fields.targetSelection } : {}),
      fence: ctx.fence,
      handoverRecorded: true
    },
    { messageId: card.messageId, expect, ...(owed && { owed }) },
    receipt
  )
}
