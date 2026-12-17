// Retryable final-answer delivery for a turn that still owns its status card.
import { deliverLarkAnswer } from './lark-answer-delivery'
import type { ActiveLarkTurnUi } from './lark-bridge-delivery'
import type { LarkAnswerWorkSummary, LarkCard2 } from './lark-cards'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'
import { isLarkPermanentSendFailure, isLarkSendPermissionError } from './lark-send-permission'
import { recordLarkSentReply } from './lark-topic-history'

export async function deliverTurnEndStatusAnswer(input: {
  client: LarkRestClient
  turn: ActiveLarkTurnUi
  markdown: string
  footerText: string
  workSummary?: LarkAnswerWorkSummary
  replyInThreadDisabled: Set<string>
  cardId?: string
  patchStatusCard?: (card: LarkCard2, answerDeliveryId: string) => Promise<boolean>
  stateStore?: LarkStateStore
}): Promise<void> {
  const { client, turn, markdown, footerText, replyInThreadDisabled, cardId } = input
  const uuid = cardId ? `lark-card:${cardId}` : `lark-turn:${turn.appId}:${turn.startedAt}`
  let cardPatched = false
  const updateStatusCard =
    cardId && input.patchStatusCard
      ? async (card: LarkCard2): Promise<boolean> => {
          if (cardPatched) {
            return true
          }
          const updated = await input.patchStatusCard!(card, uuid)
          if (updated) {
            cardPatched = true
          }
          return updated
        }
      : undefined
  const attempt = async (retry: number): Promise<void> => {
    try {
      const sentId = await deliverLarkAnswer(client, turn, markdown, footerText, {
        replyInThreadDisabled,
        ...(input.workSummary ? { workSummary: input.workSummary } : {}),
        uuid,
        ...(cardId && updateStatusCard ? { statusCardMessageId: cardId, updateStatusCard } : {})
      })
      recordLarkSentReply(sentId, markdown)
      if (cardId && cardPatched) {
        input.stateStore?.removePendingStatusCard(turn.appId, cardId)
      }
    } catch (error: unknown) {
      if (isLarkSendPermissionError(error) || isLarkPermanentSendFailure(error) || retry >= 5) {
        console.warn('[lark-bridge] direct turn-end delivery failed', error)
        return
      }
      const timer = setTimeout(() => void attempt(retry + 1), Math.min(30_000, 1_000 * 2 ** retry))
      timer.unref?.()
    }
  }
  await attempt(0)
}
