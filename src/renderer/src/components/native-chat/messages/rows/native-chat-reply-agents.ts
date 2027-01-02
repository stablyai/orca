import { parseAgentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { isCodexJournalItemId } from '#shared/agent-session/view/messages/codex-heartbeat-display-text'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { createContext } from 'react'

export const NativeChatReplyAgents = createContext<ReadonlyMap<string, string> | null>(null)

export function replyAgentsById(messages: readonly NativeChatMessage[]) {
  const agents = new Map<string, string>()
  let firstAgent: string | undefined
  let mixed = false
  for (const message of messages) {
    if (
      message.role !== 'assistant' ||
      message.journalRevision === undefined ||
      message.state === 'running' ||
      !message.blocks.some(
        (block) =>
          block.type === 'image-ref' ||
          (block.type === 'text' &&
            !block.presentation &&
            !block.providerFrame &&
            block.text.trim())
      )
    ) {
      continue
    }
    const identity = parseAgentJournalItemKey(message.id)
    const agent = identity?.provider === 'legacy' ? identity.agent : identity?.provider
    const author = agent === 'orca' && isCodexJournalItemId(message.id) ? 'codex' : agent
    if (!isTuiAgent(author)) {
      continue
    }
    firstAgent ??= author
    mixed ||= author !== firstAgent
    agents.set(message.id, author)
  }
  return mixed ? agents : null
}
