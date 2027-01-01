import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  isStructuredAgentSessionToolAction,
  structuredAgentSessionToolCallBlock
} from '#shared/agent-session/view/messages/structured-agent-session-tool-call-block'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'

/** The message that draws a chat item. A tool call is no message of its own: it joins the one before it. */
export function nativeChatMessageIdOfItem(
  itemId: string,
  items: readonly AgentJournalRenderItem[],
  messages: readonly NativeChatMessage[]
): string {
  if (messages.some(({ id }) => id === itemId)) {
    return itemId
  }
  const body = items.find((item) => item.itemId === itemId)?.body
  if (!isStructuredAgentSessionToolAction(body)) {
    return itemId
  }
  const { callId } = structuredAgentSessionToolCallBlock(body, itemId)
  const holder = messages.find(({ blocks }) =>
    blocks.some((block) => block.type === 'tool-call' && block.callId === callId)
  )
  return holder?.id ?? itemId
}
