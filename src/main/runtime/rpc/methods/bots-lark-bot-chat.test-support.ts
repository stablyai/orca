import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'

/** A chat in the bot's home: how `bots.lark.postOwner` recognises the caller's chat as a bot's. */
export const BOT_CHAT = 'sess-bot-scout-home'

export function installBotChatSessions(): void {
  const store = {
    getConversation: (sessionId: string) =>
      sessionId === BOT_CHAT ? { location: { workspaceId: folderWorkspaceKey('ws-scout') } } : null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botOfSession reads only deps.store.getConversation(id).location.workspaceId.
  setStructuredAgentSessionHost({ deps: { store } } as unknown as StructuredAgentSessionHost)
}
