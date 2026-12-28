import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { ChatTabsPart } from '../../session-tabs/chat/chat-tabs-part'

/** Automatic close requires a background chat with no teammate tab or draft to retire. */
export function isHeldInChatTab(
  store: Pick<StructuredAgentSessionHost['deps']['store'], 'isSessionInBackground'>,
  sessionId: string,
  chats?: Pick<ChatTabsPart, 'chatTabPeople'>,
  teammateTabs?: ReadonlySet<string>
): boolean {
  return (
    !store.isSessionInBackground(sessionId) ||
    (teammateTabs
      ? teammateTabs.has(sessionId)
      : (chats?.chatTabPeople(sessionId).some((person) => person !== 'owner') ?? false))
  )
}

/** The owner and teammate lists commit independently. Whichever finishes last retires the fork. */
export async function closeUnheldSideChat(
  sessionId: string,
  hasTeammate: (home: string) => boolean
): Promise<void> {
  const store = getStructuredAgentSessionHost()?.deps.store
  const chat = store?.getConversation(sessionId)
  if (!store || chat?.forkedFrom?.sideChat !== 'open') {
    return
  }
  const held = () => store.isSessionTabVisible(sessionId) || hasTeammate(chat.location.workspaceId)
  if (!held()) {
    await store.updateRecord(sessionId, { kind: 'close-side-chat' }, () => {
      if (held() || getStructuredAgentSessionHost()?.deps.store !== store) {
        throw new Error('Side chat view changed during close')
      }
    })
  }
}
