import type { AgentType } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import {
  chatAgentHistoryExcerpt,
  type ChatAgentHistoryTurn
} from '../../../../shared/native-chat/agent-presence/chat-agent-history-excerpt'
import { readNativeChatTranscript } from '../../../native-chat/transcript-reader'

function historyTurn(message: NativeChatMessage): ChatAgentHistoryTurn | null {
  if (message.role !== 'user' && message.role !== 'assistant') {
    return null
  }
  const text = message.blocks
    .map((block) => (block.type === 'text' ? block.text : ''))
    .filter(Boolean)
    .join('\n')
  return text.trim() ? { role: message.role, text } : null
}

/** The chat's history excerpt read from the agent's own session file, or null when it can't be read. */
export async function readChatAgentHistoryExcerpt(
  agent: AgentType,
  sessionId: string,
  transcriptPath: string
): Promise<string | null> {
  const read = await readNativeChatTranscript(agent, sessionId, { filePath: transcriptPath }).catch(
    () => null
  )
  if (!read || 'error' in read) {
    return null
  }
  return chatAgentHistoryExcerpt(
    read.messages.map(historyTurn).filter((turn): turn is ChatAgentHistoryTurn => turn !== null)
  )
}
