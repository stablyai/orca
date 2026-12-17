// Lark adapter over shared LocalTurnUi: Thinking/Stop cards, OnIt ack reactions, in-place claim, and orphan sweep.
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { LocalTurnUi, type ActiveTurnSlot } from '../local-connectors/turn-ui'
import { clearTrailingPatchTimer } from './lark-activity-patch'
import {
  deliverLarkMessage,
  type ActiveLarkTurnUi,
  type LarkDeliveryTarget
} from './lark-bridge-delivery'
import { buildStatusCard, type LarkCardStep } from './lark-cards'
import { doneLarkTurnStepFields, type LarkTurnActivityState } from './lark-turn-progress'
import { parseLarkConversationExternalId } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import {
  acquireStatusCardUpdate,
  deletePendingStatusCard,
  isStatusCardRecalling,
  isStatusCardUpdating
} from './lark-status-card-patch'
import { sweepLarkOrphanStatusCards } from './lark-status-card-updater'

export type LarkTurnContext = LarkDeliveryTarget &
  LarkTurnActivityState & { inboundMessageId: string }
export type LarkTurnSlot = ActiveTurnSlot<LarkTurnContext, string>
export type LarkTurnUi = LocalTurnUi<LarkTurnContext, string>
export type ClaimedLarkStatusCard = {
  messageId: string
  alreadyPatched: boolean
  createdAt?: number
  steps?: LarkCardStep[]
  stepCount?: number
  stepCountCapped?: boolean
  release: () => void
}

export const toActiveLarkTurnUi = (s: LarkTurnSlot): ActiveLarkTurnUi => ({
  ...s.meta,
  deliveryIds: s.deliveryIds,
  statusMessageId: s.statusRef,
  lastPatchedAt: s.lastUpdatedAt,
  startedAt: s.startedAt
})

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
    onSlotStop: (s) => clearTrailingPatchTimer(s.meta),
    postStatus: async (s) => {
      const client = getClient(s.accountId)
      const card = buildStatusCard({
        statusText: 'Thinking…',
        canStop: true,
        stopValue: { action: 'stop', externalId: s.externalId }
      })
      return client
        ? (
            await deliverLarkMessage(client, s.meta, 'interactive', card, {
              replyInThreadDisabled
            }).catch(() => null)
          )?.messageId
        : undefined
    },
    removeStatus: async (appId, id) => {
      const card = stateStore.listPendingStatusCards(appId).find((c) => c.messageId === id)
      if (card?.patchedAnswerDeliveryId) {
        if (!isStatusCardUpdating(stateStore, appId, id)) {
          stateStore.removePendingStatusCard(appId, id)
        }
        return
      }
      const client = getClient(appId)
      if (client) {
        await deletePendingStatusCard(client, stateStore, appId, id)
      }
    },
    persistStatus: (s, messageId) =>
      stateStore.upsertPendingStatusCard({
        appId: s.accountId,
        externalId: s.externalId,
        messageId,
        deliveryIds: [...s.deliveryIds],
        createdAt: s.startedAt,
        ...doneLarkTurnStepFields(s.meta)
      }),
    listPersistedStatuses: (appId) =>
      stateStore
        .listPendingStatusCards(appId)
        .map((c) => ({ statusRef: c.messageId, deliveryIds: c.deliveryIds }))
  })
}

export async function openLarkTurn(
  turnUi: LarkTurnUi,
  stateStore: LarkStateStore,
  client: LarkRestClient,
  input: Parameters<LarkTurnUi['open']>[0],
  onRecallFailed?: (appId: string) => void
): Promise<LarkTurnSlot> {
  const slot = await turnUi.open(input)
  if (!slot.active || !slot.statusRef) {
    return slot
  }
  const recall = (appId: string, messageId: string) =>
    void deletePendingStatusCard(client, stateStore, appId, messageId).then((settled) => {
      if (!settled) {
        onRecallFailed?.(appId)
      }
    })
  for (const prev of turnUi.turns.get(slot.externalId) ?? []) {
    if (prev !== slot && prev.statusRef && prev.statusRef !== slot.statusRef) {
      const old = prev.statusRef
      prev.statusRef = undefined
      clearTrailingPatchTimer(prev.meta)
      turnUi.detachStatusStop(prev.accountId, old, prev.turnId, true)
      recall(prev.accountId, old)
    }
  }
  for (const c of stateStore.listPendingStatusCards(slot.accountId, slot.externalId)) {
    if (c.messageId !== slot.statusRef) {
      recall(slot.accountId, c.messageId)
    }
  }
  return slot
}

export async function releaseLarkTurn(
  turnUi: LarkTurnUi,
  externalId: string,
  slot: LarkTurnSlot,
  merge: boolean,
  cleanup?: {
    client: LarkRestClient
    stateStore: LarkStateStore
    onRecallFailed?: (appId: string) => void
  }
): Promise<void> {
  const q = turnUi.turns.get(externalId)
  const idx = q ? q.indexOf(slot) : -1
  if (q && idx !== -1) {
    q.splice(idx, 1)
  }
  clearTrailingPatchTimer(slot.meta)
  const running = merge ? q?.at(-1) : undefined
  if (running) {
    turnUi.stopSlot(slot, false)
    running.deliveryIds.push(...slot.deliveryIds)
    if (slot.statusRef) {
      const replaced =
        running.statusRef && running.statusRef !== slot.statusRef ? running.statusRef : undefined
      clearTrailingPatchTimer(running.meta)
      running.statusRef = slot.statusRef
      running.lastUpdatedAt = slot.lastUpdatedAt
      turnUi.bindStatusStop(running, running.statusRef)
      await turnUi.persist(running)
      if (replaced) {
        turnUi.detachStatusStop(running.accountId, replaced, running.turnId, true)
        if (cleanup) {
          void deletePendingStatusCard(
            cleanup.client,
            cleanup.stateStore,
            running.accountId,
            replaced
          ).then((settled) => {
            if (!settled) {
              cleanup.onRecallFailed?.(running.accountId)
            }
          })
        }
      }
    }
    return
  }
  if (q?.length === 0) {
    turnUi.turns.delete(externalId)
  }
  await turnUi.retireSlot(slot)
}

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
  if (parsed && stateStore) {
    for (const card of stateStore.listPendingStatusCards(parsed.appId, externalId)) {
      if (
        card.deliveryIds.some((id) => answered.has(id)) &&
        (!card.patchedAnswerDeliveryId || card.patchedAnswerDeliveryId === answerId)
      ) {
        byId.set(card.messageId, {
          appId: card.appId,
          messageId: card.messageId,
          alreadyPatched: Boolean(
            card.patchConfirmed && answerId && card.patchedAnswerDeliveryId === answerId
          ),
          createdAt: card.createdAt,
          ...(card.steps?.length ? { steps: card.steps } : {}),
          ...(card.stepCount !== undefined ? { stepCount: card.stepCount } : {}),
          ...(card.stepCountCapped ? { stepCountCapped: true } : {})
        })
      }
    }
  }
  // Clear in-memory statusRef synchronously before any await so live activity or turn-ended won't race it.
  for (const s of Array.from(turnUi.turns.get(externalId) ?? [])) {
    const cardId = s.statusRef
    if (!cardId || !s.deliveryIds.some((id) => answered.has(id))) {
      continue
    }
    turnUi.detachStatusStop(s.accountId, cardId, s.turnId, true)
    s.statusRef = undefined
    clearTrailingPatchTimer(s.meta)
    const live = doneLarkTurnStepFields(s.meta)
    const existing = byId.get(cardId)
    if (existing) {
      if (live.steps) {
        Object.assign(existing, live)
      }
      continue
    }
    byId.set(cardId, {
      appId: parsed?.appId ?? s.accountId,
      messageId: cardId,
      alreadyPatched: false,
      createdAt: s.startedAt,
      ...live
    })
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

export function bindStatusCardDrainerCallbacks(
  turnUi: LarkTurnUi,
  stateStore: LarkStateStore,
  onRecallFailed?: (appId: string) => void
) {
  return {
    claimStatusCard: async (
      client: LarkRestClient,
      extId: string,
      ids: readonly string[],
      answerId: string
    ): Promise<ClaimedLarkStatusCard | undefined> => {
      const cards = collectAnswered(turnUi, extId, ids, stateStore, answerId).filter(
        (c) => !isStatusCardRecalling(stateStore, c.appId, c.messageId)
      )
      const primary = cards.findLast((c) => c.alreadyPatched) ?? cards.at(-1)
      if (!primary) {
        return undefined
      }
      const release = acquireStatusCardUpdate(stateStore, primary.appId, primary.messageId)
      const liveRefs = new Set(
        (turnUi.turns.get(extId) ?? []).flatMap((s) => (s.statusRef ? [s.statusRef] : []))
      )
      const superseded = new Set<string>(
        cards.filter((s) => s.messageId !== primary.messageId).map((s) => s.messageId)
      )
      for (const c of stateStore.listPendingStatusCards(primary.appId, extId)) {
        if (
          c.messageId !== primary.messageId &&
          !liveRefs.has(c.messageId) &&
          !c.patchedAnswerDeliveryId &&
          !isStatusCardUpdating(stateStore, primary.appId, c.messageId)
        ) {
          superseded.add(c.messageId)
        }
      }
      for (const cardId of superseded) {
        if (!(await deletePendingStatusCard(client, stateStore, primary.appId, cardId))) {
          onRecallFailed?.(primary.appId)
        }
      }
      const { appId: _appId, ...claimed } = primary
      return { ...claimed, release }
    },
    recallStatusCard: (client: LarkRestClient, extId: string, ids: readonly string[]) =>
      recallAnsweredTurnCards(turnUi, client, extId, ids, stateStore),
    sweepOrphanStatusCards: (journal: ConnectorReplyJournal, _c: LarkRestClient, appId: string) =>
      sweepLarkOrphanStatusCards(turnUi, stateStore, journal, appId)
  }
}
