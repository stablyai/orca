// Sends a turn's final answer: a card, text when Lark refuses the card, or a preview plus reply.md.
import { botLarkServiceName } from '../../shared/bot-types'
import { larkActionUuid } from './lark-action-refs'
import { withoutInlineCode } from './lark-answer-markdown'
import {
  deliverLarkCard,
  deliverLarkMessage,
  isLarkCardContentRefusal,
  isLarkTextRefusal,
  type LarkDeliveryTarget
} from './lark-bridge-delivery'
import { buildNoteCard, prepareAnswerDelivery, type LarkCard2 } from './lark-cards'
import type { LarkMentionText } from './lark-mentions'
import type { LarkRestClient } from './lark-rest-client'

/**
 * Delivers a final answer card (or >24KB reply.md + summary); throws on failure so the outbox retries.
 * Words Lark refuses go once more without inline code, then a line says so. A refused id is unused, so
 * all forms share `options.uuid`: for the hour Lark remembers it, a retry or restart shows only one.
 */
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
  const textOptions = { ...options, handlesTextRefusal: true }
  const partOptions = (part: 'card' | 'file') => ({
    ...options,
    uuid: larkActionUuid(options.uuid, part)
  })
  const orRefused = (error: unknown): null => {
    if (!isLarkTextRefusal(error)) {
      throw error
    }
    return null
  }
  const sendCard = async (
    card: LarkCard2,
    fallbackText: string,
    opts: typeof textOptions = textOptions
  ) => {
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
      // Its own id: Lark wants a new one for new content, and a retry must not post twice.
      const uuid = larkActionUuid(opts.uuid, 'text')
      const sent = await deliverLarkMessage(
        client,
        target,
        'text',
        { text: fallbackText },
        { ...opts, uuid }
      )
      return sent.messageId || undefined
    }
  }
  let fileSent = false
  const sendWords = async (words: typeof answer): Promise<{ messageId?: string } | null> => {
    const delivery = await prepareAnswerDelivery(words)
    if (delivery.mode === 'card') {
      return sendCard(delivery.card, words.message)
        .then((messageId) => ({ messageId }))
        .catch(orRefused)
    }
    if (!fileSent) {
      const uploaded = await client
        .uploadFile({
          fileName: delivery.fileName,
          fileType: 'stream',
          bytes: delivery.fileBytes
        })
        .catch(orRefused)
      if (!uploaded) {
        return null
      }
      if (!uploaded.fileKey) {
        throw new Error('Lark file upload returned no file key')
      }
      // Send the full file first so a summary card never goes out claiming an attachment that failed.
      // The file message carries only a file_key, so a 403 here is not a text refusal and must retry.
      await deliverLarkMessage(
        client,
        target,
        'file',
        { file_key: uploaded.fileKey },
        partOptions('file')
      )
      fileSent = true
    }
    const cardOptions = { ...textOptions, ...partOptions('card') }
    return sendCard(delivery.summaryCard, 'Full response attached as reply.md.', cardOptions)
      .then((messageId) => ({ messageId }))
      .catch(orRefused)
  }
  let sent = await sendWords(answer)
  const quoted = sent ? null : await withoutInlineCode(answer)
  if (quoted) {
    sent = await sendWords({ ...answer, ...quoted })
  }
  if (!sent) {
    const line = `${botLarkServiceName(client)} refused this answer. Read it in Orca.`
    const lineOptions = {
      ...textOptions,
      ...(fileSent ? partOptions('card') : {}),
      updateStatusCard: undefined
    }
    await deliverLarkCard(client, target, buildNoteCard(line), lineOptions)
  }
  return sent?.messageId
}
