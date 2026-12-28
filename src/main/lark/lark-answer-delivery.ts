// Sends a turn's final answer: a card, text when Lark refuses the card, or a preview plus reply.md.
import { fitsLarkPlainMessage } from '#shared/connectors/lark-message-size'
import { botLarkServiceName } from '../../shared/bot-types'
import { larkActionUuid } from './lark-action-refs'
import { withoutInlineCode } from './lark-answer-markdown'
import {
  deliverLarkCard,
  deliverLarkMessage,
  isLarkCardContentRefusal,
  isLarkMessageTypeRefusal,
  isLarkTextRefusal,
  type LarkDeliveryTarget
} from './lark-bridge-delivery'
import { fillLarkWords, larkCardText } from './lark-card-words'
import { buildNoteCard, prepareAnswerDelivery, type LarkCard2 } from './lark-cards'
import type { LarkMentionText } from './lark-mentions'
import { isLarkPermanentSendFailure } from './lark-send-permission'
import type { LarkRestClient } from './lark-rest-client'

/**
 * Delivers a final answer card (or >24KB summary + reply.md); throws on failure so the outbox retries.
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
    plain?: true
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
    if (options.plain) {
      const sent = await deliverLarkMessage(
        client,
        target,
        'text',
        { text: words.message },
        textOptions
      )
      return { messageId: sent.messageId || undefined }
    }
    const delivery = await prepareAnswerDelivery(words)
    const sendCard = async (card: LarkCard2, opts = textOptions) => {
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
        const text =
          delivery.mode === 'card' ? words.message : 'Full response attached as reply.md.'
        // Its own id: Lark wants a new one for new content, and a retry must not post twice.
        const uuid = larkActionUuid(opts.uuid, 'text')
        const sent = await deliverLarkMessage(client, target, 'text', { text }, { ...opts, uuid })
        return sent.messageId || undefined
      }
    }
    if (delivery.mode === 'card') {
      return { messageId: await sendCard(delivery.card) }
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
  const orRefused = (error: unknown): null => {
    const disallowedText =
      options.plain && isLarkMessageTypeRefusal(error) && isLarkPermanentSendFailure(error)
    if (!disallowedText && !isLarkTextRefusal(error, options.plain)) {
      throw error
    }
    return null
  }
  // A queued reply can grow when mentions are expanded. Deliver the notice through the
  // same outbox send so losing the notice does not silently retire the original reply.
  const cannotSendPlain = options.plain && !fitsLarkPlainMessage(answer.message)
  let sent = cannotSendPlain ? null : await sendWords(answer).catch(orRefused)
  const quoted = sent || options.plain ? null : await withoutInlineCode(answer)
  if (quoted) {
    sent = await sendWords({ ...answer, ...quoted }).catch(orRefused)
  }
  if (!sent) {
    const app = botLarkServiceName(client)
    const line = larkCardText((words) =>
      cannotSendPlain ? words.plainAnswerUnavailable : fillLarkWords(words.refusedAnswer, { app })
    )
    const lineOptions = { ...textOptions, updateStatusCard: undefined }
    try {
      await deliverLarkCard(client, target, buildNoteCard(line), lineOptions)
    } catch (error) {
      if (!options.plain || !isLarkMessageTypeRefusal(error)) {
        throw error
      }
      // Some destinations forbid interactive cards (230054); deliver the short notice as text instead.
      await deliverLarkMessage(client, target, 'text', { text: line.content }, lineOptions)
    }
  } else if (sent.fileKey) {
    const content = { file_key: sent.fileKey }
    await deliverLarkMessage(client, target, 'file', content, partOptions('file'))
  }
  return sent?.messageId
}
