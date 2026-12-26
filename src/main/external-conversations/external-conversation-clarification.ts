import type {
  AgentJournalQuestion,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentSessionPromptQuestions } from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import type { PendingPrompt } from '#shared/agent-status/contracts/agent-pending-prompt'
import { refusalOf } from './external-conversation-chain'
import { callerFor, envelope, type ConversationChat } from './external-conversation-chat'
import { refused, type Delivery } from './external-conversation-types'

export const SKIP_CLARIFY = 'skip-clarify'

export function linkedClarification(
  chat: ConversationChat,
  link: ExternalConversationLink,
  item: AgentJournalRenderItem
) {
  if (
    item.body.kind !== 'question' ||
    (link.source !== 'telegram' && link.source !== 'lark') ||
    chat.deps?.store?.getConversation(link.sessionId)?.provider !== 'hermes'
  ) {
    return null
  }
  const questions = agentSessionPromptQuestions(item.body)
  const [q] = questions
  return questions.length === 1 && q && (q.options.length > 0 || q.freeTextQuestionId) ? q : null
}

// Send positions because journal option IDs can exceed connector limits.
export function questionCard(
  promptId: string,
  q: AgentJournalQuestion,
  canSkip: boolean
): PendingPrompt {
  const byReply = q.multiSelect || !q.options.length
  const options = byReply
    ? []
    : q.options.map(({ label, description }, i) => ({
        id: String(i + 1),
        label,
        ...(description ? { description } : {})
      }))
  if (canSkip) {
    options.push({ id: SKIP_CLARIFY, label: 'Skip' })
  }
  const lines = [q.question]
  if (q.multiSelect) {
    lines.push(
      ...q.options.map(({ label }, i) => `${i + 1}. ${label}`),
      'Reply to this message with the numbers you want, separated by commas.'
    )
  } else if (byReply) {
    lines.push('Reply to this message with your answer.')
  }
  return {
    kind: 'question',
    promptId,
    ...(q.header ? { header: q.header } : {}),
    question: lines.join('\n'),
    options,
    ...(byReply ? { byReply: true } : {})
  }
}

export function selectedOptionIds(q: AgentJournalQuestion, text: string): string[] | null {
  const values = text.split(/[,，]/u)
  if (values.length > q.options.length) {
    return null
  }
  const ids = new Set<string>()
  for (const raw of values) {
    const value = raw.trim()
    const option = q.options[Number(value) - 1]
    if (!/^[1-9]\d*$/.test(value) || !option || ids.has(option.id)) {
      return null
    }
    ids.add(option.id)
  }
  return [...ids]
}

export async function skipClarification(
  chat: ConversationChat,
  link: ExternalConversationLink,
  item: AgentJournalRenderItem,
  signal: AbortSignal
): Promise<Delivery> {
  const prompt = { itemId: item.itemId, expectedRevision: item.revision }
  const mutation = envelope(chat, link, 'agentSession.cancel', { prompt })
  if (!mutation || signal.aborted) {
    return refused(mutation ? refusalOf(signal) : 'agent_not_reachable')
  }
  try {
    const result = await chat.cancel(callerFor(link), { prompt, envelope: mutation })
    if (result.ok) {
      return result.value.cancelled ? { outcome: 'accepted' } : refused('prompt_not_pending')
    }
    return promptRefusal(result.refusal.code)
  } catch {
    return { outcome: 'unknown', reason: 'writer_failed' }
  }
}

export function promptRefusal(code: string): Delivery {
  return refused(
    code === 'agent_session_item_revision_stale' || code === 'agent_session_already_resolved'
      ? 'prompt_not_pending'
      : 'agent_not_reachable'
  )
}
