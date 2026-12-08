import { isStructuredAgentSessionCommandRow } from '../requests/structured-agent-session-command-entry'
import { isRootAgentJournalItem } from './agent-session-journal-producer'
import type { AgentJournalRenderItem } from './agent-session-journal-types'
import { codexBrowserCompletionTitle } from './codex-browser-completion'

export function isConversationMessage(
  item: AgentJournalRenderItem,
  commands: Pick<ReadonlySet<string>, 'has'>
): boolean {
  const { body } = item
  if (
    body.kind !== 'message' ||
    !isRootAgentJournalItem(item) ||
    isStructuredAgentSessionCommandRow(item, commands)
  ) {
    return false
  }
  const conversationAuthor =
    body.role === 'user'
      ? !body.from && body.origin !== 'bot-created'
      : body.role === 'assistant' && codexBrowserCompletionTitle(item) === null
  return (
    conversationAuthor &&
    body.blocks.some(
      (block) => block.type === 'image-ref' || (block.type === 'text' && block.text.trim() !== '')
    )
  )
}
