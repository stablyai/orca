import { randomUUID } from 'node:crypto'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { isAgentSessionProviderSwitchReleased } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { clientTargetFields } from '../../agent-session-journal/journal-sql-turn-pick'
import { QueuedMessageAdmissionUnavailableError } from '../../agent-session-journal/queued-messages/queued-message-consume-error'
import { queuePauseHolding } from '../../agent-session-journal/queued-messages/queued-message-pause'
import {
  journalDomainAdmittedPersonal,
  type QueuedMessageRow
} from '../../agent-session-journal/queued-messages/queued-message-table'
import type { contextStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-current-work'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { AgentSessionTurnContext } from '../operations/structured-agent-session-turns'
import { markPickedSteer } from '../providers/structured-agent-session-dispatch-input'
import { assertChatTakesSend } from '../termination/structured-agent-session-update-admission'
import { settleRefusedQueuedCard } from './structured-agent-session-queued-mail'
import {
  queuedCardFit,
  queuedCardPicksOtherAgent,
  queuedSendBusy
} from './structured-agent-session-queued-send-pick'

type Work = Awaited<ReturnType<typeof contextStructuredAgentSessionCurrentWork>>
type AppendSubmission = Parameters<AgentSessionTurnContext['journal']['appendSubmission']>

/** What `target` was when its card was queued. Another agent's mail never picks, even when it
 *  follows a staged switch; a person's card that a staged retarget changed is judged afresh. */
function queuedTargetAs(
  card: QueuedMessageRow,
  target: QueuedMessageRow['targetSelection']
): 'pin' | 'pick' | undefined {
  if (card.body.from?.kind === 'agent') {
    return 'pin'
  }
  if (target !== card.targetSelection) {
    return undefined
  }
  return card.defaultTarget ? 'pin' : card.personPick ? 'pick' : undefined
}

/** Writes one queued card's hand-off to the agent. */
export async function handOverQueuedCard(
  context: StructuredAgentSessionMutationContext,
  ctx: AgentSessionTurnContext,
  card: QueuedMessageRow,
  sent: Pick<QueuedMessageRow, 'options' | 'targetSelection'> &
    Pick<NonNullable<AppendSubmission[1]>, 'expect' | 'owed'> & {
      clientMessageId: string
      /** The target as the card picked it, before a retry added the chat's options. */
      pick?: QueuedMessageRow['targetSelection']
      switchesAgent: boolean
      provider: string | undefined
      receipt: AppendSubmission[2]
    }
): Promise<void> {
  const {
    clientMessageId,
    options,
    targetSelection,
    pick,
    expect,
    owed,
    switchesAgent,
    provider,
    receipt
  } = sent
  await ctx.journal.appendSubmission(
    {
      clientMessageId,
      origin: 'client',
      payloadFingerprint: card.fingerprint,
      body: card.body,
      ...(options ? { options } : {}),
      ...clientTargetFields(
        targetSelection,
        provider,
        pick,
        queuedTargetAs(card, pick ?? targetSelection)
      ),
      fence: ctx.fence,
      handoverRecorded: true
    },
    { messageId: card.messageId, expect, ...(owed && { owed }) },
    receipt,
    () => assertChatTakesSend(context, ctx.sessionId, switchesAgent)
  )
}

/** Hands over the person's steers still waiting before a card Sent now, oldest first, so the turn
 *  gets them in the order they were sent. Paused, held and unfit steers stay for the drain. */
export async function handOverSteersAheadOfSend(
  context: StructuredAgentSessionMutationContext,
  ctx: AgentSessionTurnContext,
  record: AgentSessionRecord | null,
  work: Work,
  pressed: QueuedMessageRow
): Promise<void> {
  if (!record || !queuedSendBusy(work)) {
    return
  }
  const { queuedMessages } = ctx.journal
  const steers = (await queuedMessages.list()).filter(
    (card) =>
      card.position < pressed.position &&
      card.state === 'waiting' &&
      card.deliveryMode === 'steer' &&
      card.holdReason === null &&
      !card.body.command &&
      journalDomainAdmittedPersonal(card)
  )
  if (steers.length === 0) {
    return
  }
  const { deps } = context
  const pauses = await queuedMessages.pauses()
  const picksApply = deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()
  for (const card of steers) {
    if (queuePauseHolding(pauses, card)) {
      continue
    }
    // The drain keeps later steers behind one being edited or picked for another agent.
    if (
      queuedCardPicksOtherAgent(record, card, picksApply) ||
      (await queuedMessages.editHeld(card.messageId))
    ) {
      return
    }
    const fit = await queuedCardFit(context, ctx.sessionId, record, card, work, false, picksApply)
    if (fit.kind === 'join' ? !card.steerWithRunningTurnOptions : fit.kind !== 'send') {
      continue
    }
    try {
      deps.assertQueuedMessageAllowed?.(ctx.sessionId, card.messageId, card.body.typedBy)
    } catch (error) {
      if (error instanceof QueuedMessageAdmissionUnavailableError) {
        return
      }
      await settleRefusedQueuedCard(queuedMessages, card.messageId, error)
      continue
    }
    const clientMessageId = createStructuredAgentSessionOperationId(randomUUID)
    if (fit.kind === 'join') {
      markPickedSteer(ctx.journal, clientMessageId)
    }
    await handOverQueuedCard(context, ctx, card, {
      clientMessageId,
      options: fit.options,
      targetSelection: fit.targetSelection,
      expect: 'waiting',
      switchesAgent: false,
      provider: record.provider,
      receipt: deps.store.submissionReceipt(ctx.sessionId)
    })
    deps.onMessageAdmitted?.({
      sessionId: ctx.sessionId,
      workspaceId: record.location.workspaceId,
      clientMessageId,
      body: card.body,
      joinsRunningTurn: work.activeTurnId() !== null
    })
  }
}
