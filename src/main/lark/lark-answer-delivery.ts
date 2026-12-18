// Final Feishu/Lark answer delivery: a card plus numbered continuation replies when the answer
// does not fit in one card. Throws on failure so the outbox retries the remaining sends.
import {
  buildAnswerCard,
  serializedCardByteLength,
  LARK_CARD_MAX_BYTES,
  type LarkCard2
} from './lark-cards'
import { splitImText } from '../im-stream/im-stream-chunks'
import { LARK_ANSWER_PART_BYTES } from './lark-stream-cards'
import {
  deliverLarkCard,
  deliverLarkMessage,
  type LarkDeliveryTarget
} from './lark-bridge-delivery'
import type { LarkRestClient } from './lark-rest-client'

export async function deliverLarkAnswer(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  markdown: string,
  footerText: string,
  options: {
    replyInThreadDisabled: Set<string>
    uuid?: string
    updateStatusCard?: (card: LarkCard2) => Promise<boolean>
    statusCardMessageId?: string
    isActive?: () => boolean
  }
): Promise<string | undefined> {
  let limit = LARK_ANSWER_PART_BYTES
  let first = markdown
  let rest: string[] = []
  let card = buildAnswerCard({ markdown: first, footerText })
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const parts = splitImText(markdown, limit)
    first = parts[0] ?? ''
    rest = parts.slice(1)
    card = buildAnswerCard({ markdown: first, footerText })
    if (serializedCardByteLength(card) <= LARK_CARD_MAX_BYTES) {
      break
    }
    const next = Math.floor(limit * 0.75)
    if (next < 256) {
      throw new Error('Lark answer cannot fit into one card')
    }
    limit = next
  }
  const cardMessageId = await deliverLarkCard(client, target, card, {
    ...options,
    textFallback: first
  })
  for (const [index, part] of rest.entries()) {
    if (options.isActive && !options.isActive()) {
      throw new Error('Lark app client changed during answer delivery')
    }
    await deliverLarkMessage(
      client,
      target,
      'text',
      { text: part },
      {
        replyInThreadDisabled: options.replyInThreadDisabled,
        ...(options.uuid ? { uuid: `${options.uuid}:cont-${index + 1}` } : {})
      }
    )
  }
  return cardMessageId
}
