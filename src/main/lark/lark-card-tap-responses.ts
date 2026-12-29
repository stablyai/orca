// What a tap on a Feishu/Lark card answers: a toast, and a grey card in place of one no longer open.
import { unwrapLocalLinks } from '../../shared/markdown/unwrap-local-links'
import { larkCardText, type LarkCardText } from './lark-card-words'
import { buildResolvedPromptCard, larkPlainWords } from './lark-cards'
import { isLarkStreamConversation } from './lark-group-stream'
import { parseLarkConversationExternalId } from './lark-message-text'
import type { LarkStateStore } from './lark-state-store'
import type { LarkCardActionResponse } from './lark-ws-events'

export const larkToast = (
  type: 'info' | 'success' | 'warning',
  content: string
): LarkCardActionResponse => ({ toast: { type, content } })

export const staleLarkCard = (
  title: string | LarkCardText,
  note = larkCardText((words) => words.noLongerPending),
  text?: string
): LarkCardActionResponse => ({
  toast: { type: 'info', content: note.content },
  card: { type: 'raw', data: buildResolvedPromptCard({ title, text, note }) }
})

/** A question still open though its card is from before a restart. */
export function openLarkQuestionCard(
  stateStore: LarkStateStore,
  externalId: string,
  question: { header?: string; text: string }
): LarkCardActionResponse {
  // A reply outside the topic reaches another chat of the assistant.
  const inTopic = parseLarkConversationExternalId(externalId)?.containerId.startsWith('omt_')
  const way = inTopic
    ? 'replyInTopic'
    : isLarkStreamConversation(stateStore, externalId)
      ? 'answerByReply'
      : 'replyInChat'
  return staleLarkCard(
    question.header ?? larkCardText((words) => words.question),
    larkCardText((words) => words[way]),
    larkPlainWords(unwrapLocalLinks(question.text))
  )
}
