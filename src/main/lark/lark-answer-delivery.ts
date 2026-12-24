// Sends a turn's final answer: a card, text when Lark refuses the card, or a preview plus reply.md.
import { larkActionUuid } from './lark-action-refs'
import {
  deliverLarkCard,
  deliverLarkMessage,
  isLarkCardContentRefusal,
  type LarkDeliveryTarget
} from './lark-bridge-delivery'
import { prepareAnswerDelivery, type LarkCard2 } from './lark-cards'
import type { LarkMentionText } from './lark-mentions'
import type { LarkRestClient } from './lark-rest-client'

/** Delivers a final answer card (or >24KB summary + reply.md); throws on failure so the outbox retries. */
export async function deliverLarkAnswer(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  answer: LarkMentionText & { footerText?: string },
  options: {
    replyInThreadDisabled: Set<string>
    uuid?: string
    updateStatusCard?: (card: LarkCard2) => Promise<boolean>
    statusCardMessageId?: string
  }
): Promise<string | undefined> {
  const delivery = await prepareAnswerDelivery(answer)
  const sendCard = async (card: LarkCard2, opts = options) => {
    try {
      return await deliverLarkCard(client, target, card, opts)
    } catch (error) {
      if (!isLarkCardContentRefusal(error)) {
        throw error
      }
      console.warn('[lark-bridge] card refused; sending the reply as text', {
        appId: target.appId,
        error
      })
      const text = delivery.mode === 'card' ? answer.message : 'Full response attached as reply.md.'
      // Its own id: Lark wants a new one for new content, and a retry must not post twice.
      const uuid = larkActionUuid(opts.uuid, 'text')
      const sent = await deliverLarkMessage(client, target, 'text', { text }, { ...opts, uuid })
      return sent.messageId || undefined
    }
  }
  if (delivery.mode === 'card') {
    return sendCard(delivery.card)
  }
  const uploaded = await client.uploadFile({
    fileName: delivery.fileName,
    fileType: 'stream',
    bytes: delivery.fileBytes
  })
  if (!uploaded.fileKey) {
    throw new Error('Lark file upload returned no file key')
  }
  const partOptions = (part: 'card' | 'file') => ({
    ...options,
    uuid: options.uuid ? `${options.uuid}:${part}` : undefined
  })
  const cardMessageId = await sendCard(delivery.summaryCard, partOptions('card'))
  await deliverLarkMessage(
    client,
    target,
    'file',
    { file_key: uploaded.fileKey },
    partOptions('file')
  )
  return cardMessageId
}
