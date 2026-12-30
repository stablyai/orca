import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'

type ChatHost = {
  deps: Pick<StructuredAgentSessionHost['deps'], 'isBotHome' | 'isWorkerChat'> & {
    store: Pick<StructuredAgentSessionHost['deps']['store'], 'getConversation'>
  }
}

/** A bot's or worker's chat: a terminal copy would show the instructions Orca gave its agent. */
export function refusesTerminalCopy(
  sessionId: string,
  host: ChatHost | null = getStructuredAgentSessionHost()
): boolean {
  const chat = host?.deps.store.getConversation(sessionId)
  return (
    !!chat &&
    (host?.deps.isBotHome?.(chat.location.workspaceId) === true ||
      host?.deps.isWorkerChat?.(chat) === true)
  )
}

/** Orca offers no such copy, so only an older client or a direct call reads this. */
export function assertTerminalCopyAllowed(sessionId: string): void {
  if (refusesTerminalCopy(sessionId)) {
    throw new Error('This chat cannot be copied to a new CLI.')
  }
}
