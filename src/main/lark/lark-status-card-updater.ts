// Builds the in-place status-card updater and orphan-sweep check for Lark status cards.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { deliverLarkAnswer, type ActiveLarkTurnUi } from './lark-bridge-delivery'
import type { LarkCard2 } from './lark-cards'
import { doneLarkTurnStepFields } from './lark-turn-progress'
import {
  larkConversationExternalId,
  larkReplyAccount,
  parseLarkConversationExternalId
} from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'
import {
  deletePendingStatusCard,
  isStatusCardUpdating,
  updateOrRecallStatusCard
} from './lark-status-card-patch'
import {
  openLarkTurn,
  type ClaimedLarkStatusCard,
  type LarkTurnSlot,
  type LarkTurnUi
} from './lark-status-cards'
import { recordLarkSentReply } from './lark-topic-history'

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

/** Sweeps orphan cards and throws when any settled orphan failed to recall transiently so the drainer retries. */
export async function sweepLarkOrphanStatusCards(
  turnUi: LarkTurnUi,
  stateStore: LarkStateStore,
  journal: ConnectorReplyJournal,
  appId: string
): Promise<void> {
  const account = larkReplyAccount(appId)
  await turnUi.sweepOrphans(appId, journal, account)
  const live = new Set(
    [...turnUi.turns.values()]
      .flat()
      .filter((s) => s.accountId === appId && s.statusRef)
      .map((s) => s.statusRef!)
  )
  const remaining = stateStore
    .listPendingStatusCards(appId)
    .filter(
      (c) =>
        !live.has(c.messageId) &&
        !c.patchedAnswerDeliveryId &&
        !isStatusCardUpdating(stateStore, appId, c.messageId)
    )
  if (remaining.length === 0) {
    return
  }
  const owed = new Set(
    (await journal.read()).filter((r) => r.account === account).map((r) => r.deliveryId)
  )
  if (remaining.some((c) => c.deliveryIds.every((id) => !owed.has(id)))) {
    throw new Error('lark_orphan_status_card_recall_pending')
  }
}

/** Settles a turn-ended status card: outbox turns drain/sweep, direct turns patch in place or recall. */
export async function settleTurnEndStatusCard(params: {
  client: LarkRestClient
  stateStore: LarkStateStore
  turn: ActiveLarkTurnUi
  stateOnly: boolean
  markdown: string | undefined
  nowMs: number
  replyInThreadDisabled: Set<string>
  drainOutbox?: () => void
}): Promise<void> {
  const {
    client,
    stateStore,
    turn,
    stateOnly,
    markdown,
    nowMs,
    replyInThreadDisabled,
    drainOutbox
  } = params
  if (stateOnly) {
    if (!turn.statusMessageId) {
      return
    }
    if (drainOutbox) {
      drainOutbox()
      return
    }
    const cardId = turn.statusMessageId
    turn.statusMessageId = undefined
    await deletePendingStatusCard(client, stateStore, turn.appId, cardId)
    return
  }
  const cardId = turn.statusMessageId
  turn.statusMessageId = undefined
  if (!markdown) {
    if (cardId) {
      await deletePendingStatusCard(client, stateStore, turn.appId, cardId)
    }
    return
  }
  const tookMs = Math.max(0, nowMs - turn.startedAt)
  const tookSec = Math.max(1, Math.round(tookMs / 1_000))
  const { steps, stepCount, stepCountCapped } = doneLarkTurnStepFields(turn)
  const workSummary = steps
    ? {
        steps,
        ...(stepCount !== undefined ? { totalSteps: stepCount } : {}),
        ...(stepCountCapped ? { totalStepsCapped: true } : {}),
        tookMs
      }
    : undefined
  const footerText = workSummary ? turn.botName : `${turn.botName} · Took ${tookSec}s`
  await deliverLarkAnswer(client, turn, markdown, footerText, {
    replyInThreadDisabled,
    workSummary,
    ...(cardId
      ? {
          statusCardMessageId: cardId,
          updateStatusCard: (card) =>
            updateOrRecallStatusCard(client, stateStore, turn.appId, cardId, card)
        }
      : {})
  })
    .then((sentId) => recordLarkSentReply(sentId, markdown))
    .catch((error: unknown) => console.warn('[lark-bridge] direct turn-end delivery failed', error))
}

export function openLarkMessageTurn(params: {
  turnUi: LarkTurnUi
  stateStore: LarkStateStore
  client: LarkRestClient
  routed: LarkRoutedMessage
  externalId: string
  statusMessageId?: string
  replyToMessageId?: string
  onRecallFailed?: (appId: string) => void
}): Promise<LarkTurnSlot> {
  const { routed, externalId, statusMessageId, replyToMessageId } = params
  const { appId } = routed.app
  const { messageId } = routed.event
  return openLarkTurn(
    params.turnUi,
    params.stateStore,
    params.client,
    {
      accountId: appId,
      externalId,
      deliveryId: messageId,
      existingStatusRef: statusMessageId,
      meta: {
        appId,
        botName: routed.bot.name,
        chatId: routed.event.chatId,
        replyToMessageId: routed.isGroup ? replyToMessageId : undefined,
        isGroup: routed.isGroup,
        inboundMessageId: messageId
      }
    },
    params.onRecallFailed
  )
}

export async function cancelLarkConversation(params: {
  seam: ExternalConversationSeam | null
  host: ExternalConversationHost
  stateStore: LarkStateStore
  turnUi: LarkTurnUi
  appId: string
  externalId: string
  openMessageId?: string
  now: number
}): Promise<boolean> {
  const { seam, host, stateStore, turnUi, appId, externalId, openMessageId, now } = params
  const parsed = parseLarkConversationExternalId(externalId)
  if (!seam || !parsed || parsed.appId !== appId) {
    return false
  }
  const thread = stateStore.findThread(appId, { rootMessageId: parsed.containerId })
  const canonical = thread ? larkConversationExternalId(appId, thread.threadId) : externalId
  const target = turnUi.resolveStopByStatus(appId, canonical, openMessageId)
  if (!target) {
    return false
  }
  const res = await seam.cancel(
    host,
    { source: 'lark', externalId: canonical },
    `stop_${appId}_${now}`,
    target.turnId
  )
  return res.outcome === 'accepted'
}
