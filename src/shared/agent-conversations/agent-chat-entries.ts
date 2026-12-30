import type { AgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-types'
import { isRootAgentJournalItem } from '../agent-session/journal/agent-session-journal-producer'
import { journalRowReplyText } from '../agent-session/view/messages/antigravity-invented-user-turn'
import { agentSessionPromptQuestions } from '../agent-session/requests/prompts/agent-session-question-answer'
import type { AgentReadEntry } from './agent-conversation-contracts'
import { isAgentSessionContextClear } from '../agent-session/conversation-context/agent-session-context-clear'

/** Whether a chat item can become an `orca agent read` entry by its kind alone: its own
 *  messages, failures, tool calls, approvals and questions, and the `/clear` divider the chat
 *  shows. Other status frames, turn markers and subagent rows never do. */
export function isAgentChatEntryKind(item: AgentJournalRenderItem): boolean {
  if (!isRootAgentJournalItem(item)) {
    return false
  }
  const { body } = item
  return (
    isAgentSessionContextClear(body) ||
    (body.kind === 'message' && body.role !== 'reasoning') ||
    (body.kind === 'status' && body.tone === 'error') ||
    body.kind === 'tool-call' ||
    body.kind === 'approval' ||
    body.kind === 'question'
  )
}

/** The conversation as a reader follows it. `waiting`: whether a pending approval or question
 *  can still be answered; an ended agent's stay pending in the journal but cannot. */
export function agentChatEntryOf(
  item: AgentJournalRenderItem,
  waiting: (itemId: string) => boolean
): AgentReadEntry | null {
  const entry = isAgentChatEntryKind(item) ? entryBodyOf(item, waiting) : null
  return entry && { id: item.itemId, timestamp: item.observedAt, ...entry }
}

function entryBodyOf(
  item: AgentJournalRenderItem,
  waiting: (itemId: string) => boolean
): AgentReadEntry | null {
  const { body } = item
  if (body.kind === 'message') {
    const text = body.blocks
      .map((block) =>
        block.type === 'text'
          ? journalRowReplyText(item.itemId, body.role, block.text)
          : block.type === 'image-ref'
            ? '[image]'
            : ''
      )
      .filter((part) => part.length > 0)
      .join('\n')
      .trim()
    return text.length > 0 ? { kind: 'message', role: body.role, text } : null
  }
  if (body.kind === 'status') {
    // The divider is Orca's own line, like the history's other host notices.
    return isAgentSessionContextClear(body)
      ? { kind: 'message', role: 'system', text: String(body.text) }
      : { kind: 'error', text: String(body.text) }
  }
  if (body.kind === 'tool-call') {
    return { kind: 'tool', name: body.name, state: body.state }
  }
  if (body.kind === 'approval') {
    return {
      kind: 'approval',
      text: body.title,
      pending: body.resolution.state === 'pending' && waiting(item.itemId)
    }
  }
  if (body.kind === 'question') {
    return {
      kind: 'question',
      // Grouped prompts keep their real questions in `questions`; `question` is then a heading.
      text: agentSessionPromptQuestions(body)
        .map((question) => question.question)
        .join('\n'),
      pending: body.resolution.state === 'pending' && waiting(item.itemId)
    }
  }
  return null
}
