// Sends a card that may tag people the chat's member list lacks.
import { isLarkCardContentRefusal } from './lark-bridge-delivery'
import type { LarkAnswerDelivery, LarkCard2 } from './lark-cards'
import type { LarkMentionText } from './lark-mentions'

export const larkDeliveryCard = (delivery: LarkAnswerDelivery): LarkCard2 =>
  delivery.mode === 'card' ? delivery.card : delivery.summaryCard

/** The same card with those tags as words, never longer than the tag, so it still fits. */
function withTagsAsWords(card: LarkCard2, words: ReadonlyMap<string, string>): LarkCard2 {
  const elements = card.body.elements.map((element) => {
    if (typeof element.content !== 'string') {
      return element
    }
    const content = element.content.replace(/<at id=(\w+)><\/at>/g, (tag, id: string) => {
      const shown = words.get(id)
      return !shown ? tag : Buffer.byteLength(shown) <= tag.length ? shown : `@${id}`
    })
    return { ...element, content }
  })
  return { ...card, body: { elements } }
}

/**
 * Lark refuses a whole card over one id it can't find: the card then goes once more with the unchecked
 * tags as words, and `note` says so. A refused send id is unused, so both tries can share it.
 */
export async function sendTaggedLarkCard<T>(
  { unchecked }: LarkMentionText,
  card: LarkCard2,
  send: (card: LarkCard2) => Promise<T>,
  signal: AbortSignal | undefined
): Promise<{ sent: T; note?: string }> {
  try {
    return { sent: await send(card) }
  } catch (error) {
    if (!unchecked || !isLarkCardContentRefusal(error) || signal?.aborted) {
      throw error
    }
    return {
      sent: await send(withTagsAsWords(card, unchecked)),
      note: `Feishu / Lark refused the mention of ${[...unchecked.keys()].join(', ')}, so it is plain text and notified no one.`
    }
  }
}
