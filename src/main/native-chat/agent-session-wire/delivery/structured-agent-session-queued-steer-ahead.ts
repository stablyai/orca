import { randomUUID } from 'node:crypto'
import { createStructuredAgentSessionOperationId } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { QueuedMessageRow } from '../../agent-session-journal/queued-messages/queued-message-table'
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
import { canSteerStructuredQueuedMessage } from './structured-agent-session-queued-gate'
import {
  queuedCardPicksOtherAgent,
  queuedSendOptions
} from './structured-agent-session-queued-send-pick'

/** A person's steers still waiting ahead of a card Sent now, such as behind mail the agent has not
 *  read: they were meant for this turn first, so they go just before it. Paused, edited or
 *  unsteerable ones stay. */
async function steersAheadOfSend(
  context: StructuredAgentSessionMutationContext,
  ctx: Pick<AgentSessionTurnContext, 'sessionId' | 'journal'>,
  record: AgentSessionRecord | null,
  work: Awaited<ReturnType<typeof contextStructuredAgentSessionCurrentWork>>,
  row: QueuedMessageRow
): Promise<QueuedMessageRow[]> {
  const { queuedMessages } = ctx.journal
  if (work.activeTurnId() === null || (await queuedMessages.pauses()).length > 0) {
    return []
  }
  const steering = {
    record,
    work,
    child: context.sessions.get(ctx.sessionId)?.child,
    stopping: await context.readStopping(ctx.sessionId),
    adapter: context.deps.adapter
  }
  const picksApply =
    context.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()
  const ahead: QueuedMessageRow[] = []
  for (const card of await queuedMessages.list()) {
    if (
      card.position < row.position &&
      card.state === 'waiting' &&
      card.holdReason === null &&
      card.deliveryMode === 'steer' &&
      card.unattended === false &&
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

/** Hands each such steer to the agent just before the Sent card, in queue order. */
export async function handOverSteersAheadOfSend(
  context: StructuredAgentSessionMutationContext,
  ctx: Pick<AgentSessionTurnContext, 'sessionId' | 'journal' | 'fence'>,
  record: AgentSessionRecord | null,
  work: Awaited<ReturnType<typeof contextStructuredAgentSessionCurrentWork>>,
  row: QueuedMessageRow
): Promise<void> {
  const picksApply =
    context.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()
  for (const card of await steersAheadOfSend(context, ctx, record, work, row)) {
    const fields = steerAheadHandoverFields(context, record, card, picksApply)
    try {
      await handOverQueuedCard(
        context,
        ctx,
        card,
        'waiting',
        createStructuredAgentSessionOperationId(randomUUID),
        fields
      )
    } catch (error) {
      // A steer that changed or went stale stays out of this Send; only its own card is withdrawn,
      // never the card the person pressed. An unconfirmed mailbox refuses the whole Send as before.
      if (error instanceof QueuedMessageNotConsumableError) {
        continue
      }
      if (error instanceof QueuedMessageNotOwedError && error.owed !== 'unavailable') {
        await ctx.journal.queuedMessages.withdraw([card.messageId], undefined, true)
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
  // The owed check is read-only, so asking it here and again at the handover changes nothing.
  const owed = admitQueuedMessage(context.deps, ctx.sessionId, card.messageId, card.body)?.()
  if (owed === 'stale' || owed === 'unavailable') {
    throw new QueuedMessageNotOwedError(card.messageId, owed)
  }
}

/** Writes one queued card's hand-off to the agent as a submission, owed mail admitted first. */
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
  receipt?: Parameters<AgentSessionTurnContext['journal']['appendSubmission']>[2]
): Promise<void> {
  const owed = admitQueuedMessage(context.deps, ctx.sessionId, card.messageId, card.body)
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
