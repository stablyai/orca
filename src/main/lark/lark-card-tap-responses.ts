// What a tap on a Feishu/Lark card answers: a toast, and a grey card in place of one no longer open.
import { unwrapLocalLinks } from '#shared/markdown/unwrap-local-links'
import { fillLarkWords, larkCardText, type LarkCardText } from './lark-card-words'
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
  question: { header?: string; text: string },
  topicMentionName?: string | null
): LarkCardActionResponse {
  // A reply outside the topic reaches another chat of the assistant.
  const parsed = parseLarkConversationExternalId(externalId)
  const thread = parsed
    ? stateStore.findThread(parsed.appId, { threadId: parsed.containerId })
    : null
  const inTopic = Boolean(parsed?.containerId.startsWith('omt_') || thread?.openedByRun)
  // Require positive group-topic metadata so evicted DM topics fall back to replyInTopic.
  const mentionName = thread && !thread.direct && inTopic ? topicMentionName?.trim() : undefined
  const way = inTopic
    ? 'replyInTopic'
    : isLarkStreamConversation(stateStore, externalId)
      ? 'answerByReply'
      : 'replyInChat'
  return staleLarkCard(
    question.header ?? larkCardText((words) => words.question),
    larkCardText((words) =>
      mentionName
        ? fillLarkWords(words.replyByMentionInTopic, { name: larkPlainWords(mentionName) })
        : words[way]
    ),
    larkPlainWords(unwrapLocalLinks(question.text))
  )
}
