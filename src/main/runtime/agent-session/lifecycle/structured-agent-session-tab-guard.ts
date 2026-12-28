import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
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

const closes = new Map<string, Promise<void>>()
const retiring = new Set<string>()

export function sideChatRetiring(sessionId: string): boolean {
  return retiring.has(sessionId)
}

/** Close one view at a time. Synchronous teammate opens may join until the final write is admitted. */
export function closeSideChatView(
  host: StructuredAgentSessionHost,
  sessionId: string,
  close: (beginRetirement: () => true) => Promise<void>
): Promise<void> {
  return runKeyedSerializedOperation(closes, sessionId, async () => {
    try {
      await close(() => {
        retiring.add(sessionId)
        return true
      })
    } finally {
      if (
        retiring.delete(sessionId) &&
        host.deps.store.getConversation(sessionId)?.forkedFrom?.sideChat === 'closed'
      ) {
        // A teammate's last tab can close without a provider stop or a status removal.
        try {
          host.publishConversationName(sessionId)
        } catch (error) {
          host.deps.logger.warn('publishing side chat retirement failed', {
            scope: 'tab-close',
            sessionId,
            error
          })
        }
      }
    }
  })
}
