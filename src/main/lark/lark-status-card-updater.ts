import { deliverSingleCardReply } from './lark-single-card-reply'
// Builds the in-place status-card updater, turn-end settlement, and Stop helper for Lark status cards.
import type { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  deliverLarkAnswer,
  deliverLarkCard,
  resolveLarkDeliveryTarget,
  type ActiveLarkTurnUi,
  type LarkDeliveryTarget
} from './lark-bridge-delivery'
import { buildNoteCard, buildSettledStatusCard, type LarkCard2 } from './lark-cards'
import { larkConversationExternalId, parseLarkConversationExternalId } from './lark-message-text'
import { larkMentionText } from './lark-mentions'
import { sendOwnLarkAnswer } from './lark-own-answers'
import type { LarkReplyDrainer } from './lark-reply-drainer'
import type { LarkRestClient } from './lark-rest-client'
import { isLarkSendPermissionError, type LarkSendOutcome } from './lark-send-permission'
import type { LarkStateStore } from './lark-state-store'
import {
  acquireStatusCardUpdate,
  deletePendingStatusCard,
  updateOrRecallStatusCard
} from './lark-status-card-patch'
import {
  toActiveLarkTurnUi,
  type ClaimedLarkStatusCard,
  type LarkTurnUi
} from './lark-status-cards'
import { recordLarkSentReply } from './lark-topic-history'
import {
  buildDirectLarkTurnReply,
  resolveLarkAnswerFooter,
  resolveLarkSettledStatusKind,
  resolveLarkSettledTurnFields
} from './lark-turn-progress'

export function buildLarkStatusCardUpdater(
  client: LarkRestClient,
  stateStore: LarkStateStore,
  appId: string,
  answerDeliveryId: string | undefined,
  claimed: ClaimedLarkStatusCard | undefined,
  folded = false
): ((card: LarkCard2) => Promise<boolean>) | undefined {
  if (!claimed) {
    return undefined
  }
  const alreadyDone = folded ? Boolean(claimed.alreadyFolded) : claimed.alreadyPatched
  return alreadyDone
    ? async () => {
        await stateStore.flush({ throwOnError: true })
        return true
      }
    : (card: LarkCard2) =>
        updateOrRecallStatusCard(client, stateStore, appId, claimed.messageId, card, {
          ...(answerDeliveryId ? { answerDeliveryId } : {}),
          ...(folded ? { folded: true } : {}),
          releaseClaim: claimed.release
        })
}

/** Folds the status card in place and posts the reply as a new message so Feishu notifies (Stop folds in place only). */
export async function deliverLarkTurnReply(params: {
  client: LarkRestClient
  stateStore: LarkStateStore
  appId: string
  target: LarkDeliveryTarget
  fill: { outcome: string; answerDeliveryId: string; tookMs?: number; filledAt: number }
  markdown: string
  replyInThreadDisabled: Set<string>
  claimed?: ClaimedLarkStatusCard
  handoffRoot?: string
  persistPatch?: boolean
  /** The messages it answers, by id. */
  requests?: readonly string[]
}): Promise<void> {
  const { client, stateStore, appId, target, fill, markdown, replyInThreadDisabled, claimed } =
    params
  const { outcome, answerDeliveryId } = fill
  const patchId = params.persistPatch === false ? undefined : answerDeliveryId
  const replyOpts = { replyInThreadDisabled, uuid: answerDeliveryId }
  const updater = (folded = false) =>
    buildLarkStatusCardUpdater(client, stateStore, appId, patchId, claimed, folded)
  if (claimed?.singleCard || target.singleCard) {
    return deliverSingleCardReply(params)
  }
  if (outcome === 'cancelled' || outcome === 'withdrawn') {
    const settled = resolveLarkSettledTurnFields(fill, claimed)
    const update = updater()
    if (update && (await update(buildSettledStatusCard({ kind: 'stopped', ...settled })))) {
      return
    }
    await deliverLarkCard(
      client,
      target,
      buildSettledStatusCard({ kind: 'stopped', ...settled, footerText: target.botName }),
      replyOpts
    )
    return
  }
  // Before the fold, so the answer follows it at once.
  const answer =
    outcome === 'no_answer' ? undefined : await larkMentionText(client, target, markdown)
  let folded = false
  if (claimed && !claimed.alreadyPatched) {
    folded = await updater(true)!(
      buildSettledStatusCard({
        kind: resolveLarkSettledStatusKind(outcome),
        ...resolveLarkSettledTurnFields(fill, claimed)
      })
    )
  }
  const legacyInPlace = claimed?.alreadyPatched
    ? { statusCardMessageId: claimed.messageId, updateStatusCard: updater() }
    : undefined
  const options = { ...replyOpts, ...legacyInPlace }
  if (!answer) {
    await deliverLarkCard(client, target, buildNoteCard(markdown), options)
    return
  }
  const footerText = resolveLarkAnswerFooter(target.botName, fill, folded)
  const written = { appId, botName: target.botName, requests: params.requests ?? [] }
  const sentId = await sendOwnLarkAnswer(written, () =>
    deliverLarkAnswer(client, target, { ...answer, footerText }, options)
  )
  recordLarkSentReply(sentId, answer.plain)
}

/** Handles a direct (non-stateOnly) turn-ended event through the same outcome/delivery path as the outbox. */
export async function deliverDirectLarkTurnEnd(params: {
  client: LarkRestClient
  stateStore: LarkStateStore
  getBotNameForApp: (appId: string) => string
  replyInThreadDisabled: Set<string>
  appId: string
  event: Extract<ConversationEvent, { kind: 'turn-ended' }>
  ended: ActiveLarkTurnUi | undefined
  nowMs: number
  onSendOutcome?: (appId: string, outcome: LarkSendOutcome) => void
  clearAckReactions?: (appId: string, messageIds: readonly string[]) => Promise<void>
  drainOutbox?: () => Promise<void>
}): Promise<void> {
  const { client, stateStore, appId, event, ended, nowMs, replyInThreadDisabled } = params
  const { externalId } = event.conversation
  const target =
    ended ?? resolveLarkDeliveryTarget(stateStore, params.getBotNameForApp, appId, externalId)
  const direct = target
    ? buildDirectLarkTurnReply(event, target.botName, ended?.startedAt, nowMs)
    : null
  const cardId = ended?.statusMessageId
  if (ended) {
    ended.statusMessageId = undefined
  }
  if (!target || !direct || direct.markdown === null) {
    if (cardId && ended && !ended.partialIds) {
      await deletePendingStatusCard(client, stateStore, ended.appId, cardId)
    }
    if (ended && !ended.partialIds) {
      void params.clearAckReactions?.(appId, ended.deliveryIds)?.catch(() => undefined)
    } else if (!direct && params.drainOutbox) {
      await params.drainOutbox()
    }
    return
  }
  const claimed: ClaimedLarkStatusCard | undefined =
    cardId && ended
      ? {
          messageId: cardId,
          singleCard: ended.singleCard,
          partialIds: ended.partialIds,
          alreadyPatched: false,
          createdAt: ended.startedAt,
          release: acquireStatusCardUpdate(stateStore, ended.appId, cardId)
        }
      : undefined
  try {
    await deliverLarkTurnReply({
      client,
      stateStore,
      appId,
      target,
      fill: direct.fill,
      markdown: direct.markdown,
      replyInThreadDisabled,
      claimed,
      persistPatch: false
    })
    if (!ended) {
      params.onSendOutcome?.(appId, 'sent')
    }
  } catch (err: unknown) {
    if (ended?.singleCard || ended?.partialIds) {
      throw err
    }
    if (!ended && isLarkSendPermissionError(err)) {
      params.onSendOutcome?.(appId, 'missing_permission')
    }
    console.warn('[lark-bridge] direct turn-end delivery failed', err)
  } finally {
    claimed?.release()
    if (ended && !ended.partialIds) {
      void params.clearAckReactions?.(appId, ended.deliveryIds)?.catch(() => undefined)
    }
  }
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
  // 旧回合的延迟结束事件不能弹出下一轮已经绑定的卡片。
  const { answerDeliveryId, turnId } = event
  const stale = head?.turnId !== undefined && turnId != null && turnId < head.turnId
  if (
    head?.meta.singleCard &&
    (stale || (answerDeliveryId && !head.deliveryIds.includes(answerDeliveryId)))
  ) {
    if (hasJournal) {
      await drainer.drain(appId)
    }
    return
  }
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
      answerDeliveryId && head.deliveryIds.includes(answerDeliveryId) ? answerDeliveryId : undefined
    // 已入队时由发件箱确认。直接交付须在编辑成功后才能裁剪共享槽。
    if (endedId && head.meta.singleCard && head.deliveryIds.length > 1) {
      if (hasJournal && event.stateOnly) {
        return
      }
      if (!event.stateOnly) {
        const partial = {
          ...toActiveLarkTurnUi(head),
          deliveryIds: [endedId],
          partialIds: [endedId]
        }
        await drainer.handleTurnEnded(appId, event, partial, nowMs)
      }
      turnUi.trimSlotDeliveries(head, new Set([endedId]))
      await turnUi.persist(head)
      void ackReactions.clear(appId, [endedId]).catch(() => undefined)
      return
    }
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
