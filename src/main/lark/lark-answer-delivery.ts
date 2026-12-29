// Sends a turn's final answer: text for short plain words or a refused card, a card, or a preview plus reply.md.
import { botLarkServiceName } from '../../shared/bot-types'
import { larkActionUuid } from './lark-action-refs'
import { withoutInlineCode } from './lark-answer-markdown'
import {
  deliverLarkCard,
  deliverLarkMessage,
  isLarkCardContentRefusal,
  isLarkTextRefusal,
  isLarkTypeRefusal,
  type LarkDeliveryTarget
} from './lark-bridge-delivery'
import { fillLarkWords, larkCardText } from './lark-card-words'
import { buildNoteCard, prepareAnswerDelivery, type LarkCard2 } from './lark-cards'
import type { LarkMentionText } from './lark-mentions'
import type { LarkRestClient } from './lark-rest-client'

/**
 * Delivers a final answer as text or a card (or >24KB summary + reply.md); throws on failure so the outbox retries.
 * Words Lark refuses go once more without inline code, then a line says so. A refused id is unused, so
 * all forms share `options.uuid`: for the hour Lark remembers it, a retry or restart shows only one.
 */
export async function deliverLarkAnswer(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  answer: LarkMentionText & { tookMs?: number; botName?: string },
  options: {
    replyInThreadDisabled: Set<string>
    uuid?: string
    updateStatusCard?: (card: LarkCard2) => Promise<boolean>
    statusCardMessageId?: string
  }
): Promise<string | undefined> {
  const textOptions = { ...options, handlesTextRefusal: true }
  const partOptions = (part: 'card' | 'file') => ({
    ...options,
    uuid: options.uuid ? `${options.uuid}:${part}` : undefined
  })
  const sendWords = async (words: typeof answer) => {
    const delivery = await prepareAnswerDelivery(words)
    const sendCard = async (card: LarkCard2, opts: typeof textOptions & { text?: string }) => {
      try {
        return await deliverLarkCard(client, target, card, opts)
      } catch (error) {
        // With `text` set, the chat already refused text before this card.
        if (!isLarkCardContentRefusal(error) || opts.text !== undefined) {
          throw error
        }
        console.warn('[lark-bridge] card refused; sending the reply as text', {
          appId: target.appId,
          error
        })
        const text =
          delivery.mode === 'card' ? words.message : 'Full response attached as reply.md.'
        // Its own id: Lark wants a new one for new content, and a retry must not post twice.
        const uuid = larkActionUuid(opts.uuid, 'text')
        const sent = await deliverLarkMessage(client, target, 'text', { text }, { ...opts, uuid })
          // Not a card again: the refusal of the first one stands.
          .catch((refused: unknown) => {
            throw isLarkTypeRefusal(refused) ? error : refused
          })
        return sent.messageId || undefined
      }
    }
    if (delivery.mode === 'card') {
      return { messageId: await sendCard(delivery.card, { ...textOptions, text: delivery.text }) }
    }
    const { fileKey } = await client.uploadFile({
      fileName: delivery.fileName,
      fileType: 'stream',
      bytes: delivery.fileBytes
    })
    if (!fileKey) {
      throw new Error('Lark file upload returned no file key')
    }
    const cardOptions = { ...textOptions, ...partOptions('card') }
    return { messageId: await sendCard(delivery.summaryCard, cardOptions), fileKey }
  }
  let refusedAsBoth = false
  const orRefused = (error: unknown): null => {
    refusedAsBoth = isLarkCardContentRefusal(error)
    if (!refusedAsBoth && !isLarkTextRefusal(error)) {
      throw error
    }
    return null
  }
  let sent = await sendWords(answer).catch(orRefused)
  const quoted = sent || refusedAsBoth ? null : await withoutInlineCode(answer)
  if (quoted) {
    sent = await sendWords({ ...answer, ...quoted }).catch(orRefused)
  }
  if (!sent) {
    const app = botLarkServiceName(client)
    const line = larkCardText((words) => fillLarkWords(words.refusedAnswer, { app }))
    const lineOptions = { ...textOptions, updateStatusCard: undefined }
    await deliverLarkCard(client, target, buildNoteCard(line), lineOptions)
  } else if (sent.fileKey) {
    const content = { file_key: sent.fileKey }
    await deliverLarkMessage(client, target, 'file', content, partOptions('file'))
  }
  return sent?.messageId
}
