// Builds the in-place status-card updater, turn-end settlement, and Stop helper for Lark status cards.
import type { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  deliverLarkCard,
  resolveLarkDeliveryTarget,
  type ActiveLarkTurnUi,
  type LarkDeliveryTarget
} from './lark-bridge-delivery'
import { deliverLarkAnswer } from './lark-answer-delivery'
import { buildNoteCard, buildSettledStatusCard, type LarkCard2 } from './lark-cards'
import { larkConversationExternalId, parseLarkConversationExternalId } from './lark-message-text'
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
import { mergeLarkProcessWorkSummary, type LarkProcess } from './lark-stream-cards'
import {
  buildDirectLarkTurnReply,
  doneLarkTurnStepFields,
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
  persistPatch?: boolean
  process?: LarkProcess | null
  isActive?: () => boolean
}): Promise<void> {
  const { client, stateStore, appId, target, fill, markdown, replyInThreadDisabled, claimed } =
    params
  const { outcome, answerDeliveryId } = fill
  const baseFields = resolveLarkSettledTurnFields(fill, claimed)
  const baseSummary = baseFields.steps
    ? {
        steps: baseFields.steps,
        ...(baseFields.totalSteps !== undefined ? { totalSteps: baseFields.totalSteps } : {}),
        ...(baseFields.totalStepsCapped ? { totalStepsCapped: true } : {}),
        ...(baseFields.tookMs !== undefined ? { tookMs: baseFields.tookMs } : {})
      }
    : undefined
  const merged = mergeLarkProcessWorkSummary(baseSummary, params.process)
  const settledFields = merged
    ? {
        steps: merged.steps,
        ...(merged.totalSteps !== undefined ? { totalSteps: merged.totalSteps } : {}),
        ...(merged.totalStepsCapped ? { totalStepsCapped: true } : {}),
        ...(merged.tookMs !== undefined ? { tookMs: merged.tookMs } : {}),
        ...(merged.thinking ? { thinking: merged.thinking } : {})
      }
    : baseFields
  const patchId = params.persistPatch === false ? undefined : answerDeliveryId
  const replyOpts = { replyInThreadDisabled, uuid: answerDeliveryId }
  const updater = (folded = false) =>
    buildLarkStatusCardUpdater(client, stateStore, appId, patchId, claimed, folded)
  if (outcome === 'cancelled' || outcome === 'withdrawn') {
    const stoppedCard = buildSettledStatusCard({
      kind: 'stopped',
      ...settledFields,
      footerText: `${markdown} · ${target.botName}`
    })
    await deliverLarkCard(client, target, stoppedCard, {
      ...replyOpts,
      statusCardMessageId: claimed?.messageId,
      updateStatusCard: updater()
    })
    return
  }
  let folded = false
  if (claimed && !claimed.alreadyPatched) {
    folded = await updater(true)!(
      buildSettledStatusCard({
        kind: resolveLarkSettledStatusKind(outcome),
        ...settledFields
      })
    )
  }
  const legacyInPlace = claimed?.alreadyPatched
    ? { statusCardMessageId: claimed.messageId, updateStatusCard: updater() }
    : undefined
  if (outcome === 'no_answer') {
    await deliverLarkCard(client, target, buildNoteCard(markdown), {
      ...replyOpts,
      ...legacyInPlace
    })
    return
  }
  const footerText = resolveLarkAnswerFooter(target.botName, fill, folded)
  const sentId = await deliverLarkAnswer(client, target, markdown, footerText, {
    ...replyOpts,
    ...legacyInPlace,
    ...(params.isActive ? { isActive: params.isActive } : {})
  })
  recordLarkSentReply(sentId, markdown)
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
  isActive?: () => boolean
}): Promise<void> {
  const { client, stateStore, appId, event, ended, nowMs, replyInThreadDisabled } = params
  const target =
    ended ??
    resolveLarkDeliveryTarget(
      stateStore,
      params.getBotNameForApp,
      appId,
      event.conversation.externalId
    )
  const direct = target
    ? buildDirectLarkTurnReply(event, target.botName, ended?.startedAt, nowMs)
    : null
  const cardId = ended?.statusMessageId
  if (ended) {
    ended.statusMessageId = undefined
  }
  if (!target || !direct || direct.markdown === null) {
    if (cardId && ended) {
      await deletePendingStatusCard(client, stateStore, ended.appId, cardId)
    }
    if (ended) {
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
          alreadyPatched: false,
          createdAt: ended.startedAt,
          ...doneLarkTurnStepFields(ended),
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
      persistPatch: false,
      ...(params.isActive ? { isActive: params.isActive } : {})
    })
    if (!ended) {
      params.onSendOutcome?.(appId, 'sent')
    }
  } catch (err: unknown) {
    if (!ended && isLarkSendPermissionError(err)) {
      params.onSendOutcome?.(appId, 'missing_permission')
    }
    console.warn('[lark-bridge] direct turn-end delivery failed', err)
  } finally {
    claimed?.release()
    if (ended) {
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
