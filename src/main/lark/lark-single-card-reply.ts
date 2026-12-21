import type { deliverLarkTurnReply } from './lark-status-card-updater'
import { isSingleCardStatus, reserveSingleCardMention } from './lark-single-card-scope'
import { resolveLarkSettledTurnFields } from './lark-turn-progress'
import { makeCard } from './lark-progress-cards'
import { appendSingleCardResults } from './lark-single-card-results'
import { recordLarkSentReply } from './lark-topic-history'
import { updateOrRecallStatusCard } from './lark-status-card-patch'

export async function deliverSingleCardReply(
  params: Parameters<typeof deliverLarkTurnReply>[0]
): Promise<void> {
  const { client, stateStore, appId, claimed, fill, markdown } = params
  const { outcome, answerDeliveryId } = fill
  const patchId = params.persistPatch === false ? undefined : answerDeliveryId
  // 原卡不存在或归属无法核实时，禁止走普通补发路径。
  const card = claimed && stateStore.getPendingStatusCard(appId, claimed.messageId)
  if (!claimed || !card || !isSingleCardStatus(stateStore, card)) {
    throw new Error('Single-card reply has no verified original card')
  }
  if (claimed.alreadyPatched) {
    await stateStore.flush({ throwOnError: true })
    return
  }
  const { tookMs } = resolveLarkSettledTurnFields(fill, claimed)
  const success = outcome === 'answered' && !params.handedOff
  const label = success
    ? 'Completed'
    : params.handedOff
      ? 'Handed off'
      : outcome === 'cancelled' || outcome === 'withdrawn'
        ? 'Stopped'
        : 'Unable to finish. Check Orca.'
  const title = tookMs === undefined ? label : `${label} · ${Math.round(tookMs / 1000)}s`
  const mention =
    success && !claimed.partialIds ? await reserveSingleCardMention(stateStore, card) : []
  const text = success ? `${title}\n${markdown}` : title
  const answer = makeCard(mention)
  const visible = appendSingleCardResults(answer, card, text)
  const updated = await updateOrRecallStatusCard(
    client,
    stateStore,
    appId,
    card.messageId,
    answer,
    {
      answerDeliveryId: patchId,
      partial: claimed.partialIds
        ? { id: answerDeliveryId, ids: claimed.partialIds, text }
        : undefined
    }
  )
  if (!updated) {
    throw new Error('Single-card reply was not delivered')
  }
  if (success) {
    recordLarkSentReply(card.messageId, visible)
  }
}
