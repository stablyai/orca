// Lark adapter over shared LocalTurnUi: Thinking/Stop cards, OnIt ack reactions, in-place claim, and orphan sweep.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { LocalTurnUi, type ActiveTurnSlot } from '../local-connectors/turn-ui'
import {
  deliverLarkMessage,
  type ActiveLarkTurnUi,
  type LarkDeliveryTarget
} from './lark-bridge-delivery'
import { buildStatusCard } from './lark-cards'
import { larkReplyAccount, parseLarkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import {
  acquireStatusCardUpdate,
  deletePendingStatusCard,
  isStatusCardRecalling,
  isStatusCardUpdating,
  patchLiveStatusCard,
  settleTurnEndStatusCard,
  updateOrRecallStatusCard
} from './lark-status-card-patch'

export {
  deletePendingStatusCard,
  patchLiveStatusCard,
  settleTurnEndStatusCard,
  updateOrRecallStatusCard
}
export type LarkTurnContext = LarkDeliveryTarget & { inboundMessageId: string }
export type LarkTurnSlot = ActiveTurnSlot<LarkTurnContext, string>
export type LarkTurnUi = LocalTurnUi<LarkTurnContext, string>
export type ClaimedLarkStatusCard = {
  messageId: string
  alreadyPatched: boolean
  release: () => void
}

export const toActiveLarkTurnUi = (s: LarkTurnSlot): ActiveLarkTurnUi => ({
  ...s.meta,
  deliveryIds: s.deliveryIds,
  statusMessageId: s.statusRef,
  lastPatchedAt: s.lastUpdatedAt,
  startedAt: s.startedAt
})

const cardFor = (botName: string, externalId: string, statusText: string) =>
  buildStatusCard({ statusText, botName, canStop: true, stopValue: { action: 'stop', externalId } })

export function createLarkTurnUi(p: {
  stateStore: LarkStateStore
  getClient: (appId: string) => LarkRestClient | null
  replyInThreadDisabled: Set<string>
  now: () => number
  patchThrottleMs: number
}): LarkTurnUi {
  const { stateStore, getClient, replyInThreadDisabled, now, patchThrottleMs } = p
  return new LocalTurnUi<LarkTurnContext, string>({
    now,
    activityThrottleMs: patchThrottleMs,
    ackOn: async ({ appId, inboundMessageId: id }) => {
      const rx = await getClient(appId)?.addReaction(id, 'OnIt')
      return rx?.reactionId ? () => getClient(appId)?.deleteReaction(id, rx.reactionId) : undefined
    },
    postStatus: async (s) => {
      const client = getClient(s.accountId)
      const card = cardFor(s.meta.botName, s.externalId, 'Thinking…')
      return client
        ? (
            await deliverLarkMessage(client, s.meta, 'interactive', card, {
              replyInThreadDisabled
            }).catch(() => null)
          )?.messageId
        : undefined
    },
    updateStatus: async (s, text) => {
      const client = getClient(s.accountId)
      if (client && s.statusRef) {
        const card = cardFor(s.meta.botName, s.externalId, text)
        await patchLiveStatusCard(client, stateStore, s.accountId, s.statusRef, card)
      }
    },
    removeStatus: async (appId, id) => {
      const client = getClient(appId)
      if (client) {
        await deletePendingStatusCard(client, stateStore, appId, id)
      }
    },
    persistStatus: ({
      accountId: appId,
      externalId,
      statusRef: messageId,
      deliveryIds,
      createdAt
    }) =>
      stateStore.upsertPendingStatusCard({ appId, externalId, messageId, deliveryIds, createdAt }),
    listPersistedStatuses: (appId, extId) =>
      stateStore.listPendingStatusCards(appId, extId).map((c) => ({
        accountId: c.appId,
        externalId: c.externalId,
        statusRef: c.messageId,
        deliveryIds: c.deliveryIds,
        createdAt: c.createdAt
      })),
    canRemovePersistedStatus: (appId, id) => !isStatusCardUpdating(stateStore, appId, id)
  })
}

export async function openLarkTurn(
  turnUi: LarkTurnUi,
  stateStore: LarkStateStore,
  client: LarkRestClient,
  input: Parameters<LarkTurnUi['open']>[0]
): Promise<LarkTurnSlot> {
  const slot = await turnUi.open(input)
  if (!slot.active || !slot.statusRef) {
    return slot
  }
  for (const prev of turnUi.turns.get(slot.externalId) ?? []) {
    if (prev !== slot && prev.statusRef && prev.statusRef !== slot.statusRef) {
      const old = prev.statusRef
      prev.statusRef = undefined
      turnUi.detachStatusStop(prev.accountId, old, prev.turnId, true)
      void deletePendingStatusCard(client, stateStore, prev.accountId, old)
    }
  }
  for (const c of stateStore.listPendingStatusCards(slot.accountId, slot.externalId)) {
    if (
      c.messageId !== slot.statusRef &&
      !isStatusCardUpdating(stateStore, slot.accountId, c.messageId)
    ) {
      void deletePendingStatusCard(client, stateStore, slot.accountId, c.messageId)
    }
  }
  return slot
}

export async function releaseLarkTurn(
  turnUi: LarkTurnUi,
  externalId: string,
  slot: LarkTurnSlot,
  merge: boolean
): Promise<void> {
  const q = turnUi.turns.get(externalId)
  const idx = q ? q.indexOf(slot) : -1
  if (q && idx !== -1) {
    q.splice(idx, 1)
  }
  const running = merge ? q?.at(-1) : undefined
  if (running) {
    turnUi.stopSlot(slot, false)
    running.deliveryIds.push(...slot.deliveryIds)
    running.acks.push(...slot.acks)
    if (slot.statusRef) {
      running.statusRef = slot.statusRef
      running.lastUpdatedAt = slot.lastUpdatedAt
      turnUi.bindStatusStop(running, running.statusRef)
      await turnUi.persist(running)
    }
    return
  }
  if (q?.length === 0) {
    turnUi.turns.delete(externalId)
  }
  await turnUi.retireSlot(slot, true)
}

function collectAnswered(
  turnUi: LarkTurnUi,
  externalId: string,
  deliveryIds: readonly string[],
  stateStore?: LarkStateStore,
  answerId?: string
) {
  const answered = new Set(deliveryIds)
  const seen = new Set<string>()
  const parsed = parseLarkConversationExternalId(externalId)
  const cards = (
    parsed && stateStore ? stateStore.listPendingStatusCards(parsed.appId, externalId) : []
  )
    .filter(
      (c) =>
        c.deliveryIds.some((id) => answered.has(id)) &&
        (!c.patchedAnswerDeliveryId || c.patchedAnswerDeliveryId === answerId)
    )
    .map((c) => {
      seen.add(c.messageId)
      return {
        appId: c.appId,
        messageId: c.messageId,
        alreadyPatched: Boolean(
          c.patchConfirmed && answerId && c.patchedAnswerDeliveryId === answerId
        )
      }
    })
  const ackClearings: Promise<void>[] = []
  for (const s of Array.from(turnUi.turns.get(externalId) ?? [])) {
    if (!s.deliveryIds.some((id) => answered.has(id))) {
      continue
    }
    ackClearings.push(turnUi.clearSlotAcks(s))
    if (s.statusRef) {
      if (!seen.has(s.statusRef)) {
        seen.add(s.statusRef)
        cards.push({
          appId: parsed?.appId ?? s.accountId,
          messageId: s.statusRef,
          alreadyPatched: false
        })
      }
      turnUi.detachStatusStop(s.accountId, s.statusRef, s.turnId, true)
      s.statusRef = undefined
    }
  }
  return { cards, clearAcks: () => Promise.all(ackClearings).then(() => undefined) }
}

export async function recallAnsweredTurnCards(
  turnUi: LarkTurnUi,
  client: LarkRestClient,
  externalId: string,
  deliveryIds: readonly string[],
  stateStore?: LarkStateStore
): Promise<void> {
  const { cards, clearAcks } = collectAnswered(turnUi, externalId, deliveryIds, stateStore)
  await clearAcks()
  for (const c of cards) {
    await deletePendingStatusCard(client, stateStore, c.appId, c.messageId)
  }
}

export function bindStatusCardDrainerCallbacks(turnUi: LarkTurnUi, stateStore: LarkStateStore) {
  return {
    claimStatusCard: async (
      client: LarkRestClient,
      extId: string,
      ids: readonly string[],
      answerId: string
    ): Promise<ClaimedLarkStatusCard | undefined> => {
      const { cards: raw, clearAcks } = collectAnswered(turnUi, extId, ids, stateStore, answerId)
      const cards = raw.filter((c) => !isStatusCardRecalling(stateStore, c.appId, c.messageId))
      await clearAcks()
      const primary = cards.findLast((c) => c.alreadyPatched) ?? cards.at(-1)
      if (!primary) {
        return undefined
      }
      const release = acquireStatusCardUpdate(stateStore, primary.appId, primary.messageId)
      for (const s of cards) {
        if (s.messageId !== primary.messageId) {
          await deletePendingStatusCard(client, stateStore, s.appId, s.messageId)
        }
      }
      return { messageId: primary.messageId, alreadyPatched: primary.alreadyPatched, release }
    },
    recallStatusCard: (client: LarkRestClient, extId: string, ids: readonly string[]) =>
      recallAnsweredTurnCards(turnUi, client, extId, ids, stateStore),
    sweepOrphanStatusCards: (journal: ConnectorReplyJournal, _c: LarkRestClient, appId: string) =>
      turnUi.sweepOrphans(appId, journal, larkReplyAccount(appId), async (entry) => {
        const card = stateStore
          .listPendingStatusCards(appId)
          .find((c) => c.messageId === entry.statusRef)
        if (!card?.patchedAnswerDeliveryId) {
          return false
        }
        stateStore.removePendingStatusCard(appId, card.messageId)
        return true
      })
  }
}
