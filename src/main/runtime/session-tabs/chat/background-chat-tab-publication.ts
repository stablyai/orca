import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { ChatTabsPart } from './chat-tabs-part'

/** Opens a chat's tab for the person it was created for. */
export type ChatTabPublishing = Pick<
  ChatTabsPart,
  'publishStructuredAgentSessionTab' | 'chatTabPersonOf'
>

/** Reveals a chat session and publishes its tab without taking focus. */
export async function publishChatTabInBackground(
  chats: ChatTabPublishing,
  host: { reads: Pick<StructuredAgentSessionHost['reads'], 'revealSession'> },
  sessionId: string
): Promise<void> {
  const revealed = await host.reads.revealSession(sessionId)
  // No one asked for this tab here: it is for whom the chat was created, and no one's has none.
  const chatPerson = chats.chatTabPersonOf(revealed.sessionId)
  if (chatPerson === 'no-one') {
    return
  }
  await chats.publishStructuredAgentSessionTab({
    person: chatPerson,
    workspaceId: revealed.workspaceId,
    sessionId: revealed.sessionId,
    agent: revealed.agent,
    activate: false
  })
}
