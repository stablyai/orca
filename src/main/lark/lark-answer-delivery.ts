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

type LarkAnswerOptions = {
  replyInThreadDisabled: Set<string>
  uuid?: string
  handlesTextRefusal: boolean
  updateStatusCard?: (card: LarkCard2) => Promise<boolean>
  statusCardMessageId?: string
}

/** Sends all that holds the answer's words; the caller sends the uploaded reply.md. */
async function sendAnswerText(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  answer: LarkMentionText & { footerText?: string },
  options: LarkAnswerOptions
): Promise<{ messageId?: string; file?: { key: string; uuid?: string } }> {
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
    return { messageId: await sendCard(delivery.card) }
  }
  const uploaded = await client.uploadFile({
    fileName: delivery.fileName,
    fileType: 'stream',
    bytes: delivery.fileBytes
  })
  if (!uploaded.fileKey) {
    throw new Error('Lark file upload returned no file key')
  }
  const partUuid = (part: 'card' | 'file') => (options.uuid ? `${options.uuid}:${part}` : undefined)
  return {
    messageId: await sendCard(delivery.summaryCard, { ...options, uuid: partUuid('card') }),
    file: { key: uploaded.fileKey, uuid: partUuid('file') }
  }
}

/**
 * Delivers a final answer card (or >24KB summary + reply.md); throws on failure so the outbox retries.
 * Words Lark refuses go once more without inline code, then a line says so. A refused id is unused, so
 * all forms share `options.uuid`: for the hour Lark remembers it, a retry or restart shows only one.
 */
export async function deliverLarkAnswer(
  client: LarkRestClient,
  target: LarkDeliveryTarget,
  answer: LarkMentionText & { footerText?: string },
  answerOptions: Omit<LarkAnswerOptions, 'handlesTextRefusal'>
): Promise<string | undefined> {
  const { replyInThreadDisabled, uuid } = answerOptions
  const sending = { replyInThreadDisabled, uuid, handlesTextRefusal: true }
  const options = { ...answerOptions, ...sending }
  const unlessRefused = <T>(attempt: Promise<T>): Promise<T | undefined> =>
    attempt.catch((error: unknown) => {
      if (!isLarkTextRefusal(error)) {
        throw error
      }
      console.warn('[lark-bridge] Lark refused the words of a reply', {
        appId: target.appId,
        error
      })
      return undefined
    })
  let sent = await unlessRefused(sendAnswerText(client, target, answer, options))
  const bare = sent ? null : await withoutInlineCode(answer)
  if (bare) {
    sent = await unlessRefused(sendAnswerText(client, target, { ...answer, ...bare }, options))
  }
  if (sent) {
    const { messageId, file } = sent
    if (!file) {
      return messageId
    }
    const content = { file_key: file.key }
    const fileOptions = { ...sending, uuid: file.uuid }
    if (await unlessRefused(deliverLarkMessage(client, target, 'file', content, fileOptions))) {
      return messageId
    }
  }
  const line = `${botLarkServiceName(client)} refused this answer. Read it in Orca.`
  await deliverLarkCard(client, target, buildNoteCard(line), sending)
  return sent?.messageId
}
