// What a tap on a Feishu/Lark card answers: a toast, and a grey card in place of one no longer open.
import { unwrapLocalLinks } from '../../shared/markdown/unwrap-local-links'
import { buildResolvedPromptCard, larkPlainWords } from './lark-cards'
import { parseLarkConversationExternalId } from './lark-message-text'
import type { LarkCardActionResponse } from './lark-ws-events'

export const larkToast = (
  type: 'info' | 'success' | 'warning',
  content: string
): LarkCardActionResponse => ({ toast: { type, content } })

export const staleLarkCard = (
  title: string,
  resolutionText: string,
  toastText = resolutionText
): LarkCardActionResponse => ({
  toast: { type: 'info', content: toastText },
  card: { type: 'raw', data: buildResolvedPromptCard({ title, resolutionText }) }
})

/** A question still open though its card is from before a restart. */
export function openLarkQuestionCard(
  externalId: string,
  question: { header?: string; text: string }
): LarkCardActionResponse {
  // A reply outside the topic reaches another chat of the assistant.
  const inTopic = parseLarkConversationExternalId(externalId)?.containerId.startsWith('omt_')
  const howTo = `Reply in this ${inTopic ? 'topic' : 'chat'} to answer.`
  return staleLarkCard(
    question.header ?? 'Question',
    `${larkPlainWords(unwrapLocalLinks(question.text))}\n\n${howTo}`,
    howTo
  )
}
