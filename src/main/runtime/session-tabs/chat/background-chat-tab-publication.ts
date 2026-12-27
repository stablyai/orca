import type { OrcaRuntimeService } from '../../orca-runtime'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'

/** Reveals a chat session and publishes its tab without taking focus. */
export async function publishChatTabInBackground(
  runtime: Pick<OrcaRuntimeService, 'publishStructuredAgentSessionTab' | 'chatTabPersonOf'>,
  host: { reads: Pick<StructuredAgentSessionHost['reads'], 'revealSession'> },
  sessionId: string
): Promise<void> {
  const revealed = await host.reads.revealSession(sessionId)
  // No one asked for this tab here: it is for whom the chat was created, and no one's has none.
  const chatPerson = runtime.chatTabPersonOf(revealed.sessionId)
  if (chatPerson === 'no-one') {
    return
  }
  await runtime.publishStructuredAgentSessionTab({
    person: chatPerson,
    workspaceId: revealed.workspaceId,
    sessionId: revealed.sessionId,
    agent: revealed.agent,
    activate: false
  })
}
