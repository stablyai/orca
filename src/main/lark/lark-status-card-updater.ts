// Builds the in-place status-card updater, turn-end settlement, and Stop helper for Lark status cards.
import type { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { LarkCard2 } from './lark-cards'
import { larkConversationExternalId, parseLarkConversationExternalId } from './lark-message-text'
import type { LarkReplyDrainer } from './lark-reply-drainer'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import { updateOrRecallStatusCard } from './lark-status-card-patch'
import {
  toActiveLarkTurnUi,
  type ClaimedLarkStatusCard,
  type LarkTurnUi
} from './lark-status-cards'

export function buildLarkStatusCardUpdater(
  client: LarkRestClient,
  stateStore: LarkStateStore,
  appId: string,
  answerDeliveryId: string,
  claimed: ClaimedLarkStatusCard | undefined
): ((card: LarkCard2) => Promise<boolean>) | undefined {
  if (!claimed) {
    return undefined
  }
  return claimed.alreadyPatched
    ? async () => {
        await stateStore.flush({ throwOnError: true })
        return true
      }
    : (card: LarkCard2) =>
        updateOrRecallStatusCard(client, stateStore, appId, claimed.messageId, card, {
          answerDeliveryId,
          releaseClaim: claimed.release
        })
}

export async function cancelLarkConversation(
  deps: {
    seam: () => ExternalConversationSeam | null
    host: () => ExternalConversationHost
    stateStore: LarkStateStore
  },
  turnUi: LarkTurnUi,
  appId: string,
  externalId: string,
  now: number,
  openMessageId?: string,
  cardTurnId?: number
): Promise<boolean> {
  const seam = deps.seam()
  const parsed = parseLarkConversationExternalId(externalId)
  if (!seam || !parsed || parsed.appId !== appId) {
    return false
  }
  const thread = deps.stateStore.findThread(appId, { rootMessageId: parsed.containerId })
  const canonical = thread ? larkConversationExternalId(appId, thread.threadId) : externalId
  const live = openMessageId
    ? turnUi.stops.get(`s:${turnUi.keyOf(appId, openMessageId)}`)
    : undefined
  const target = turnUi.resolveStopByStatus(appId, canonical, openMessageId)
  if (!target && cardTurnId === undefined) {
    return false
  }
  const res = await seam.cancel(
    deps.host(),
    { source: 'lark', externalId: canonical },
    `stop_${appId}_${now}`,
    live ? (live.turnId ?? cardTurnId) : (cardTurnId ?? target?.turnId)
  )
  return res.outcome === 'accepted'
}

/** Keeps a multi-delivery Lark status card alive when only one delivery ended and another remains. */
export async function settleLarkTurnEnd(
  turnUi: LarkTurnUi,
  ackReactions: ConnectorAckReactions<string>,
  drainer: LarkReplyDrainer,
  appId: string,
  event: Extract<ConversationEvent, { kind: 'turn-ended' }>,
  hasJournal: boolean,
  nowMs: number
): Promise<void> {
  const { externalId } = event.conversation
  const head = turnUi.turns.get(externalId)?.[0]
  const headIdsBefore = head ? [...head.deliveryIds] : []
  if (head && head.deliveryIds.length > 1 && event.stateOnly && hasJournal) {
    await drainer.drain(appId)
  }
  const drainTrimmed = Boolean(head && headIdsBefore.some((id) => !head.deliveryIds.includes(id)))
  if (head && turnUi.turns.get(externalId)?.[0] === head) {
    if (drainTrimmed) {
      return
    }
    const endedId =
      event.answerDeliveryId && head.deliveryIds.includes(event.answerDeliveryId)
        ? event.answerDeliveryId
        : undefined
    if (endedId && turnUi.trimSlotDeliveries(head, new Set([endedId]))) {
      await turnUi.persist(head)
      if (!event.stateOnly || !hasJournal) {
        void ackReactions.clear(appId, [endedId]).catch(() => undefined)
      }
      await drainer.handleTurnEnded(appId, event, undefined, nowMs)
      return
    }
  }
  const ended =
    !head || turnUi.turns.get(externalId)?.[0] === head ? turnUi.shiftTurn(externalId) : undefined
  await drainer.handleTurnEnded(appId, event, ended ? toActiveLarkTurnUi(ended) : undefined, nowMs)
}
