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
import { assertUpdateAllowsSend } from '../termination/structured-agent-session-update-admission'
import {
  QueuedMessageAdmissionUnavailableError,
  QueuedMessageNotConsumableError,
  QueuedMessageNotOwedError
} from '../../agent-session-journal/queued-messages/queued-message-consume-error'
import { BotFailureError } from '../../../../shared/bots/core/bot-failure-copy'
import { canSteerStructuredQueuedMessage } from './structured-agent-session-queued-gate'
import { queuedCardPicksOtherAgent, queuedSendBusy } from './structured-agent-session-queued-send-pick'
import { queuedSendOptions } from './structured-agent-session-queued-send-options'
import { markPickedSteer } from '../providers/structured-agent-session-dispatch-input'
import { codexRunningTurnOptions } from '../../../../shared/agent-session/options/codex-message-compiler'
import { tellQueuedMessageAdmitted } from '../operations/structured-agent-session-message-admitted'
import {
  captureCodexSteeringInputs,
  codexChoicesDifferFromOpeningSends,
  codexSteerNeedsNewTurn
} from '../options/structured-agent-session-message-options'
import {
  QueuedSteersAheadBrokenError,
  queuedHandOverWritten
} from './structured-agent-session-queued-card-refusal'

/** A person's steers still waiting ahead of a card Sent now, such as behind mail the agent has not
 *  read: they were meant for this turn first, so they go just before it. Mail stays, and so does
 *  each one a pause or hold keeps: a Stop holds only cards queued before it, so a steer sent after
 *  it still goes, as the drain would take it. One the drain would wait on is a barrier, as in the
 *  drain: being edited, picking another agent, or unable to join this turn (other settings than the
 *  turn running or opening, and not sent to take the running turn's). No steer behind it goes ahead
 *  of it, though the pressed card goes. */
async function steersAheadOfSend(
  context: StructuredAgentSessionMutationContext,
  ctx: Pick<AgentSessionTurnContext, 'sessionId' | 'journal'>,
  record: AgentSessionRecord | null,
  work: Awaited<ReturnType<typeof contextStructuredAgentSessionCurrentWork>>,
  row: QueuedMessageRow,
  picksApply: boolean
): Promise<{ card: QueuedMessageRow; takesTurnOptions: boolean }[]> {
  const { queuedMessages } = ctx.journal
  // Busy as the pressed card reads it, so a turn still opening takes them in order too.
  if (!queuedSendBusy(work)) {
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
  const earlier = (await queuedMessages.list())
    .filter((card) => card.position < row.position)
    .sort((a, b) => a.position - b.position)
  const ahead: { card: QueuedMessageRow; takesTurnOptions: boolean }[] = []
  for (const card of earlier) {
    if (
      card.state !== 'waiting' ||
      card.deliveryMode !== 'steer' ||
      !journalDomainAdmittedPersonal(card)
    ) {
      continue
    }
    if (await queuedMessages.editHeld(card.messageId)) {
      break
    }
    if (
      card.holdReason !== null ||
      queuePauseHolding(pauses, card) ||
      card.body.command !== undefined
    ) {
      continue
    }
    const options = queuedSendOptions(context, record, card, false, picksApply)
    const { child } = steering
    // As the drain claims it: a message whose sender chose no settings takes the running turn's.
    const joinedOptions =
      card.steerWithRunningTurnOptions &&
      record &&
      child &&
      (await codexSteerNeedsNewTurn(record, options, child, async () => work, context.deps.adapter))
        ? codexRunningTurnOptions(
            captureCodexSteeringInputs(context.deps, record, child),
            options
          )
        : null
    // A turn still opening is checked as the pressed card is (queued-send-pick).
    const opening =
      record?.provider === 'codex' &&
      work.activeTurnId() === null &&
      codexChoicesDifferFromOpeningSends(record, options, work.queueState().owedSendingSubmissions)
    if (
      queuedCardPicksOtherAgent(record, card, picksApply) ||
      !canSteerStructuredQueuedMessage(steering, card, joinedOptions ?? undefined) ||
      opening
    ) {
      break
    }
    ahead.push({ card, takesTurnOptions: joinedOptions !== null })
  }
  return ahead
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
  const ahead = await steersAheadOfSend(context, ctx, record, work, row, picksApply)
  for (const { card, takesTurnOptions } of ahead) {
    const fields = steerAheadHandoverFields(context, record, card, picksApply)
    const clientMessageId = createStructuredAgentSessionOperationId(randomUUID)
    if (takesTurnOptions) {
      markPickedSteer(ctx.journal, clientMessageId)
    }
    try {
      // Only asked whether it may go: a refusal here records no failure, since the person pressed
      // another card. The drain's own hand-off of this steer still records one.
      await handOverQueuedCard(
        context,
        ctx,
        card,
        'waiting',
        clientMessageId,
        fields,
        undefined,
        true
      )
    } catch (error) {
      // A steer that changed stays out of this Send. Only a person's steers come here, and they
      // carry no owed check, so none of them is ever not owed.
      if (error instanceof QueuedMessageNotConsumableError) {
        continue
      }
      // A steer its guard refuses was not handed over: it stays queued for the drain to hold, which
      // then sends the ones behind it, and the card the person pressed still goes. One its guard
      // could not be asked about waits for the drain's retry, so none behind it goes ahead of it.
      if (error instanceof BotFailureError) {
        continue
      }
      if (error instanceof QueuedMessageAdmissionUnavailableError) {
        break
      }
      // A write can break after it committed, so this steer counts as handed over when it was
      // written; one that can't be read back counts as not. None behind it, nor the pressed card,
      // goes ahead of it.
      if (await queuedHandOverWritten(ctx, clientMessageId, false)) {
        handedOver += 1
        tellQueuedMessageAdmitted(context.deps, ctx.sessionId, record, {
          clientMessageId,
          body: card.body,
          steer: true
        })
        // No commit listener ran and the pressed card stays, so wake delivery as the drain does.
        context.wakeDelivery(ctx.sessionId)
      }
      // Earlier ones already reached the agent, so the Send says they went; the failure is logged.
      if (handedOver > 0) {
        context.deps.logger.warn('handing over a steer ahead of a Send failed', {
          scope: 'queued-send',
          sessionId: ctx.sessionId,
          error
        })
        throw new QueuedSteersAheadBrokenError(handedOver, error)
      }
      throw error
    }
    handedOver += 1
    // Written, so told once, as the drain tells each card it hands over.
    tellQueuedMessageAdmitted(context.deps, ctx.sessionId, record, {
      clientMessageId,
      body: card.body,
      steer: true
    })
  }
  return handedOver
}

/** Asks the update fence, the pressed card's guard and its owed check before any steer goes ahead of
 *  it, so a card that would be refused hands nothing over. Its handover asks again, since each can
 *  change between. */
export async function assertQueuedCardSendable(
  context: StructuredAgentSessionMutationContext,
  ctx: Pick<AgentSessionTurnContext, 'sessionId' | 'journal'>,
  card: QueuedMessageRow,
  expect: 'waiting' | 'returned',
  switchesAgent: boolean
): Promise<void> {
  const current = await Promise.resolve(ctx.journal.queuedMessages.get(card.messageId))
  if (current?.state !== expect || current.fingerprint !== card.fingerprint) {
    throw new QueuedMessageNotConsumableError(card.messageId, expect)
  }
  // Before the guard, so a send the update turns away records no failure on the card.
  assertUpdateAllowsSend(context, ctx.sessionId, switchesAgent)
  // The owed check is read-only; the guard admitQueuedMessage asks first is not, since the bot
  // group guard records a turn failure when it refuses. It is asked without `quiet`, as the drain
  // asks it: the person pressed this card, so its refusal is a failure of this card to record.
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
    /** A steer ahead of a Send never switches: one picking another agent stays queued. */
    switchesAgent?: boolean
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
    receipt,
    // Asked inside the writer, as every other hand-off is, since an update can close meanwhile.
    () => assertUpdateAllowsSend(context, ctx.sessionId, fields.switchesAgent ?? false)
  )
}
