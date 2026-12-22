import type { LarkReplyDrainerDeps } from './lark-reply-drainer-types'
import type { LarkRestClient } from './lark-rest-client'
import { isLocalDirectDeliveryId } from '../external-conversations/local-connector-replies'
import type { deliverLarkTurnReply } from './lark-status-card-updater'
import { isSingleCardStatus, reserveSingleCardMention } from './lark-single-card-scope'
import { resolveLarkSettledTurnFields } from './lark-turn-progress'
import { hasPendingHandoff } from './lark-state-codec'
import { makeCard } from './lark-progress-cards'
import { appendSingleCardResults } from './lark-single-card-results'
import { recordLarkSentReply } from './lark-topic-history'
import { queueCardWrite, updateOrRecallStatusCard } from './lark-status-card-patch'

export async function deliverSingleCardReply(
  params: Parameters<typeof deliverLarkTurnReply>[0]
): Promise<void> {
  const { client, stateStore, appId, claimed, fill, markdown } = params
  const { outcome, answerDeliveryId } = fill
  const patchId = params.persistPatch === false ? undefined : answerDeliveryId
  // 原卡不存在或归属无法核实时，禁止走普通补发路径。
  if (!claimed) {
    throw new Error('Missing original Lark card')
  }
  return queueCardWrite(stateStore, appId, claimed.messageId, async () => {
    const card = stateStore.getPendingStatusCard(appId, claimed.messageId)
    if (!card || !isSingleCardStatus(stateStore, card)) {
      throw new Error('Single-card reply has no verified original card')
    }
    if (claimed.alreadyPatched) {
      await stateStore.flush({ throwOnError: true })
      claimed.onPartialSent?.()
      return
    }
    const { tookMs } = resolveLarkSettledTurnFields(fill, claimed)
    const success = outcome === 'answered' && !params.handoffRoot
    const label = success
      ? 'Completed'
      : params.handoffRoot
        ? 'Handed off'
        : outcome === 'cancelled' || outcome === 'withdrawn'
          ? 'Stopped'
          : 'Unable to finish. Check Orca.'
    const title = tookMs === undefined ? label : `${label} · ${Math.round(tookMs / 1000)}s`
    const mention =
      success && !claimed.partialIds ? await reserveSingleCardMention(stateStore, card) : []
    const text =
      claimed.partialIds && isLocalDirectDeliveryId(answerDeliveryId)
        ? markdown
        : success
          ? `${title}\n${markdown}`
          : title
    const answer = makeCard(mention)
    // 同轮迟到的主动报告不能覆盖已经确认的结果。
    const visible = appendSingleCardResults(
      answer,
      card,
      card.singleCardStatus ? [card.singleCardStatus, text].join('\n\n') : text
    )
    const updated = await updateOrRecallStatusCard(
      client,
      stateStore,
      appId,
      card.messageId,
      answer,
      {
        answerDeliveryId: patchId,
        pendingFinalAnswered: success,
        pendingFinal: !patchId && !claimed.partialIds ? text : undefined,
        singleCardRoot: params.handoffRoot,
        singleCardStatus:
          !params.handoffRoot && (card.singleCardTurnId !== undefined || hasPendingHandoff(card))
            ? text
            : undefined,
        partial: claimed.partialIds
          ? {
              id: answerDeliveryId,
              ids: claimed.partialIds,
              text,
              answered: success,
              root: params.handoffRoot
            }
          : undefined
      }
    )
    if (!updated) {
      throw new Error('Single-card reply was not delivered')
    }
    claimed.onPartialSent?.()
    if (success) {
      recordLarkSentReply(card.messageId, visible)
    }
  })
}

export async function retrySingleCardReplies(
  deps: LarkReplyDrainerDeps,
  client: LarkRestClient,
  appId: string,
  stopped: () => boolean,
  pauseIfQuota: () => boolean
): Promise<boolean | null> {
  let hadFailure = false
  const { stateStore } = deps
  // 与原卡编辑串行，若另一份答案已交付则无需重发。
  for (const pending of stateStore.listPendingStatusCards(appId)) {
    if (pending.pendingFinal === undefined && !pending.singleCardReplies?.some((r) => r.pending)) {
      continue
    }
    try {
      await queueCardWrite(stateStore, appId, pending.messageId, async () => {
        const current = stateStore.getPendingStatusCard(appId, pending.messageId)
        if (
          stopped() ||
          !current ||
          (current.pendingFinal === undefined &&
            !current.singleCardReplies?.some((r) => r.pending)) ||
          deps.getSingleCardBotId?.(appId) !== process.env.ORCA_LARK_SINGLE_CARD_BOT_ID ||
          deps.hasPrompt?.(current.externalId) ||
          !isSingleCardStatus(stateStore, current)
        ) {
          return
        }
        const card = makeCard([])
        const visible = appendSingleCardResults(
          card,
          current,
          [current.singleCardStatus, current.pendingFinal].filter(Boolean).join('\n\n')
        )
        await client.patchCardMessage(current.messageId, card)
        const answered =
          (current.pendingFinal !== undefined && current.pendingFinalAnswered) ||
          current.singleCardReplies?.some((r) => r.pending && r.answered)
        if (answered) {
          recordLarkSentReply(current.messageId, visible)
        }
        const latest = stateStore.getPendingStatusCard(appId, current.messageId)
        if (!latest) {
          return
        }
        if (current.pendingFinal !== undefined && !hasPendingHandoff(latest)) {
          stateStore.removePendingStatusCard(appId, current.messageId)
        } else {
          stateStore.upsertPendingStatusCard({
            ...latest,
            ...(current.pendingFinal !== undefined
              ? {
                  pendingFinal: undefined,
                  pendingFinalAnswered: undefined,
                  patchConfirmed: true,
                  singleCardStatus: current.pendingFinal
                }
              : {}),
            singleCardReplies: latest.singleCardReplies?.map((r) => ({ ...r, pending: false }))
          })
        }
        await stateStore.flush({ throwOnError: true })
      })
    } catch {
      if (stopped() || pauseIfQuota()) {
        return null
      }
      hadFailure = true
    }
  }
  return hadFailure
}
