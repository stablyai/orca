// Settles what a Feishu/Lark turn's end leaves in the chat: its card, and a word when it paused.
import { zonedResetTime } from '../../shared/connectors/connector-failure-copy'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import { enqueueLocalPostRow } from '../external-conversations/local-connector-replies'
import { buildSettledStatusCard } from './lark-cards'
import type { LarkConversationTurns } from './lark-conversation-turns'
import type { LarkReplyDrainer } from './lark-reply-drainer'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import { updateOrRecallStatusCard } from './lark-status-card-patch'
import { toActiveLarkTurnUi, type LarkTurnSlot, type LarkTurnUi } from './lark-status-cards'

type LarkTurnEnd = {
  turnUi: LarkTurnUi
  turns: Pick<LarkConversationTurns, 'run' | 'ending' | 'ended' | 'waiting'>
  ackReactions: ConnectorAckReactions<string>
  drainer: Pick<LarkReplyDrainer, 'drain' | 'handleTurnEnded'>
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  getBotNameForApp: (appId: string) => string
  replyJournal?: () => ConnectorReplyJournal | null
  appId: string
  event: Extract<ConversationEvent, { kind: 'turn-ended' }>
  nowMs: number
}

/** Settles the card of the turn that ended; one that still stands for another message stays. */
export async function settleLarkTurnEnd(end: LarkTurnEnd): Promise<void> {
  const { turnUi, turns, ackReactions, drainer, appId, event, nowMs } = end
  const { externalId } = event.conversation
  const journal = end.replyJournal?.()
  const outboxed = event.stateOnly === true && Boolean(journal)
  const head = turns.ending(event)
  const headIdsBefore = head ? [...head.deliveryIds] : []
  // Out of line: the outbox's answers claim their cards in line.
  if (head && outboxed && (head.deliveryIds.length > 1 || head.meta.requestId)) {
    await drainer.drain(appId)
  }
  const settled = await turns.run(externalId, async () => {
    const slot = turns.ending(event)
    const requests = turns.ended(event)
    if (slot && slot === head && headIdsBefore.some((id) => !slot.deliveryIds.includes(id))) {
      return null
    }
    const endedId =
      event.answerDeliveryId && slot?.deliveryIds.includes(event.answerDeliveryId)
        ? event.answerDeliveryId
        : undefined
    if (slot && endedId && turnUi.trimSlotDeliveries(slot, new Set([endedId]))) {
      await turnUi.persist(slot)
      if (!outboxed) {
        void ackReactions.clear(appId, [endedId]).catch(() => undefined)
      }
      return undefined
    }
    if (slot?.meta.requestId && outboxed) {
      // The outbox took no answer for it: paused, or asked again in a turn of its own.
      await closeHeldLarkCards(end, [slot], event.stopReason)
      return undefined
    }
    if (!slot && !outboxed) {
      void ackReactions.clear(appId, requests).catch(() => undefined)
    }
    return slot && turnUi.shiftTurn(externalId, slot)
  })
  if (settled !== null) {
    await drainer.handleTurnEnded(
      appId,
      event,
      settled ? toActiveLarkTurnUi(settled) : undefined,
      nowMs
    )
  }
  if (await notePausedLarkTurn(turns, journal, end.getBotNameForApp(appId), event)) {
    await drainer.drain(appId)
  }
}

/** Closes cards of turns that ended without an answer to fold them. */
export async function closeHeldLarkCards(
  { turnUi, stateStore, getClient }: Pick<LarkTurnEnd, 'turnUi' | 'stateStore' | 'getClient'>,
  slots: LarkTurnSlot[],
  outcome: string | null
): Promise<void> {
  const kind = outcome === 'success' ? 'done' : outcome === 'failure' ? 'failed' : 'stopped'
  for (const slot of slots) {
    if (slot.meta.lost) {
      await turnUi.post(slot)
    }
    turnUi.shiftTurn(slot.externalId, slot)
    const client = getClient(slot.accountId)
    if (client && slot.statusRef) {
      const card = buildSettledStatusCard({ kind })
      await updateOrRecallStatusCard(
        client,
        stateStore,
        slot.accountId,
        slot.statusRef,
        card
      ).catch(() => false)
    }
  }
}

/** A turn cut by a usage limit answers later and has no reply yet: says so where no card stands. */
async function notePausedLarkTurn(
  turns: LarkTurnEnd['turns'],
  journal: ConnectorReplyJournal | null | undefined,
  botName: string,
  event: Extract<ConversationEvent, { kind: 'turn-ended' }>
): Promise<boolean> {
  const { conversation, failure } = event
  if (!event.stateOnly || failure?.category !== 'usage_limit') {
    return false
  }
  const cut = (await turns.waiting(conversation.externalId)).find((row) => row.cut)
  const resetsAt = event.resumes ? failure.usageLimit?.resetsAt : undefined
  const when = resetsAt
    ? `at ${zonedResetTime(resetsAt, event.at, failure.timeZone)}`
    : 'when usage resets'
  return cut
    ? enqueueLocalPostRow(journal, {
        account: cut.account,
        postId: `paused:${event.turnId ?? event.at}`,
        conversation,
        sessionId: cut.sessionId,
        text: `Usage limit reached. ${botName} continues ${when}.`
      })
    : false
}
