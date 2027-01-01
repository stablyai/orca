import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import {
  isStructuredAgentSessionToolAction,
  structuredAgentSessionToolCallBlock
} from '#shared/agent-session/view/messages/structured-agent-session-tool-call-block'
import {
  agentJournalItemPosition,
  compareAgentJournalPositions
} from '#shared/agent-session/journal/agent-session-journal-position'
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
  const item = items.find((entry) => entry.itemId === itemId)
  const body = item?.body
  if (!item || !isStructuredAgentSessionToolAction(body)) {
    return itemId
  }
  const { callId } = structuredAgentSessionToolCallBlock(body, itemId)
  // An agent can use a call id again in a later turn, so the nearest row before the call holds it.
  const position = agentJournalItemPosition(item)
  const holder = messages.findLast(
    ({ blocks, journalPosition }) =>
      journalPosition !== undefined &&
      compareAgentJournalPositions(journalPosition, position) <= 0 &&
      blocks.some((block) => block.type === 'tool-call' && block.callId === callId)
  )
  return holder?.id ?? itemId
}
