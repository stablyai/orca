// Sends a card whose tags were not all found in the chat's member list.
import { isLarkCardContentRefusal } from './lark-bridge-delivery'
import { prepareAnswerDelivery, type LarkAnswerDelivery, type LarkCard2 } from './lark-cards'
import type { LarkMentionText } from './lark-mentions'

export const larkDeliveryCard = (delivery: LarkAnswerDelivery): LarkCard2 =>
  delivery.mode === 'card' ? delivery.card : delivery.summaryCard

/**
 * Lark refuses a whole card over one id it can't find: it then goes once more with those tags as words,
 * and `note` says so. A refused send id is unused, so both tries can share it.
 */
export async function sendTaggedLarkCard<T>(
  text: LarkMentionText,
  card: LarkCard2,
  send: (card: LarkCard2) => Promise<T>,
  signal: AbortSignal | undefined
): Promise<{ sent: T; note?: string }> {
  try {
    return { sent: await send(card) }
  } catch (error) {
    const { ifRefused } = text
    if (!ifRefused || !isLarkCardContentRefusal(error) || signal?.aborted) {
      throw error
    }
    const words = await prepareAnswerDelivery({ ...text, markdown: ifRefused.markdown })
    return {
      sent: await send(larkDeliveryCard(words)),
      note: `Feishu / Lark refused the mention of ${ifRefused.ids.join(', ')}, so it is plain text and notified no one.`
    }
  }
}
