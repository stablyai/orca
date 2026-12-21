import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { isLocalDirectDeliveryId } from '../external-conversations/local-connector-replies'
import { larkReplyAccount, parseLarkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import { isSingleCardApp, isSingleCardStatus } from './lark-single-card-scope'
import type { LarkStateStore } from './lark-state-store'
import {
  acquireStatusCardUpdate,
  deletePendingStatusCard,
  isStatusCardRecalling
} from './lark-status-card-patch'
import type { ClaimedLarkStatusCard, LarkTurnUi } from './lark-status-cards'
type CollectedStatusCard = Omit<ClaimedLarkStatusCard, 'release'> & { appId: string }

function collectAnswered(
  turnUi: LarkTurnUi,
  externalId: string,
  deliveryIds: readonly string[],
  stateStore?: LarkStateStore,
  answerId?: string
): CollectedStatusCard[] {
  const answered = new Set(deliveryIds)
  const byId = new Map<string, CollectedStatusCard>()
  const parsed = parseLarkConversationExternalId(externalId)
  // Handle live slots first so trimmed deliveryIds update stateStore synchronously before reading it.
  for (const s of Array.from(turnUi.turns.get(externalId) ?? [])) {
    const cardId = s.statusRef
    if (s.meta.singleCard && !isSingleCardApp(s.accountId)) {
      continue
    }
    if (!cardId || !s.deliveryIds.some((id) => answered.has(id))) {
      continue
    }
    // 部分结果写入成功前保留原交付，防止新请求加入时覆盖重试所需的 ID。
    if (s.meta.singleCard && answerId && s.deliveryIds.some((id) => !answered.has(id))) {
      continue
    }
    if (turnUi.trimSlotDeliveries(s, answered)) {
      void turnUi.persist(s)
      continue
    }
    turnUi.shiftTurn(externalId, s)
    s.statusRef = undefined
    byId.set(cardId, {
      appId: parsed?.appId ?? s.accountId,
      messageId: cardId,
      singleCard: s.meta.singleCard,
      alreadyPatched: false,
      createdAt: s.startedAt
    })
  }
  if (parsed && stateStore) {
    for (const card of stateStore.listPendingStatusCards(parsed.appId, externalId)) {
      if (card.singleCard && !isSingleCardApp(parsed.appId)) {
        continue
      }
      // 共享卡保留各次已确认结果，直到最后一条交付完成。
      const previous = card.singleCardReplies ?? []
      const replay = previous.some((reply) => reply.id === answerId)
      if (!replay && !card.deliveryIds.some((id) => answered.has(id))) {
        continue
      }
      const remaining = card.deliveryIds.filter(
        (id) => !answered.has(id) && !previous.some((reply) => reply.ids.includes(id))
      )
      if (card.singleCard && answerId && (remaining.length || replay)) {
        byId.set(card.messageId, {
          appId: card.appId,
          messageId: card.messageId,
          singleCard: true,
          alreadyPatched: replay,
          partialIds: [...deliveryIds],
          onPartialSent: () => {
            const slot = turnUi.turns.get(externalId)?.find((s) => s.statusRef === card.messageId)
            if (slot) {
              turnUi.trimSlotDeliveries(slot, answered)
            }
          },
          createdAt: card.createdAt
        })
        continue
      }
      if (remaining.length > 0) {
        stateStore.upsertPendingStatusCard({ ...card, deliveryIds: remaining })
        continue
      }
      if (card.patchedAnswerDeliveryId && card.patchedAnswerDeliveryId !== answerId) {
        byId.delete(card.messageId)
        continue
      }
      const confirmedMatch = Boolean(
        card.patchConfirmed && answerId && card.patchedAnswerDeliveryId === answerId
      )
      const alreadyFolded = confirmedMatch && Boolean(card.patchFolded)
      byId.set(card.messageId, {
        appId: card.appId,
        messageId: card.messageId,
        alreadyPatched: confirmedMatch && !alreadyFolded,
        ...(alreadyFolded ? { alreadyFolded: true } : {}),
        singleCard: card.singleCard,
        createdAt: card.createdAt
      })
    }
  }
  return [...byId.values()]
}

export async function recallAnsweredTurnCards(
  turnUi: LarkTurnUi,
  client: LarkRestClient,
  externalId: string,
  deliveryIds: readonly string[],
  stateStore?: LarkStateStore
): Promise<void> {
  for (const c of collectAnswered(turnUi, externalId, deliveryIds, stateStore)) {
    await deletePendingStatusCard(client, stateStore, c.appId, c.messageId)
  }
}

export function bindStatusCardDrainerCallbacks(turnUi: LarkTurnUi, stateStore: LarkStateStore) {
  return {
    claimStatusCard: async (
      client: LarkRestClient,
      extId: string,
      ids: readonly string[],
      answerId: string,
      turnStartedAt?: number
    ): Promise<ClaimedLarkStatusCard | undefined> => {
      // 先核对入站卡，再裁剪已处理的交付。主动报告没有对应的入站消息。
      const parsed = parseLarkConversationExternalId(extId)
      // 主动报告有独立的交付 ID，只能按确切的回合绑定追加到原卡。
      if (
        parsed &&
        isSingleCardApp(parsed.appId) &&
        turnStartedAt !== undefined &&
        isLocalDirectDeliveryId(ids[0])
      ) {
        const card = stateStore
          .listPendingStatusCards(parsed.appId, extId)
          .find((c) => c.singleCardTurnId === turnStartedAt && isSingleCardStatus(stateStore, c))
        if (card) {
          return {
            messageId: card.messageId,
            singleCard: true,
            partialIds: [...ids],
            alreadyPatched: card.singleCardReplies?.some((r) => r.id === answerId) ?? false,
            release: acquireStatusCardUpdate(stateStore, parsed.appId, card.messageId)
          }
        }
      }
      if (parsed && isSingleCardApp(parsed.appId) && !isLocalDirectDeliveryId(ids[0])) {
        const thread = stateStore.findThread(parsed.appId, { threadId: parsed.containerId })
        const pending = stateStore.listPendingStatusCards(parsed.appId, extId)
        if (
          thread?.botId === process.env.ORCA_LARK_SINGLE_CARD_BOT_ID &&
          thread?.chatId === process.env.ORCA_LARK_SINGLE_CARD_CHAT_ID &&
          !pending.some(
            (card) =>
              card.deliveryIds.some((id) => ids.includes(id)) ||
              card.singleCardReplies?.some((reply) => reply.id === answerId)
          )
        ) {
          throw new Error('Missing original Lark request card')
        }
      }
      const cards = collectAnswered(turnUi, extId, ids, stateStore, answerId).filter(
        (c) => !isStatusCardRecalling(stateStore, c.appId, c.messageId)
      )
      const primary = cards.findLast((c) => c.alreadyPatched || c.alreadyFolded) ?? cards.at(-1)
      if (!primary) {
        return undefined
      }
      const release = acquireStatusCardUpdate(stateStore, primary.appId, primary.messageId)
      for (const s of cards) {
        if (s.messageId !== primary.messageId) {
          await deletePendingStatusCard(client, stateStore, s.appId, s.messageId)
        }
      }
      const { appId: _appId, ...claimed } = primary
      return { ...claimed, release }
    },
    recallStatusCard: (client: LarkRestClient, extId: string, ids: readonly string[]) =>
      recallAnsweredTurnCards(turnUi, client, extId, ids, stateStore),
    sweepOrphanStatusCards: (journal: ConnectorReplyJournal, _c: LarkRestClient, appId: string) =>
      turnUi.sweepOrphans(appId, journal, larkReplyAccount(appId))
  }
}
