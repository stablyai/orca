import { normalizeAgentSessionConversationName } from '../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import type { StructuredChatNamingDeps } from './structured-chat-naming-types'

export function createStructuredChatProviderNamer(
  deps: Pick<
    StructuredChatNamingDeps,
    'getStore' | 'getSettings' | 'workerTaskTitle' | 'isWorkerChat' | 'isBotHome'
  >,
  forget: (sessionId: string) => void,
  refresh: (workspaceId: string, sessionId: string) => void
): (sessionId: string, name: string) => Promise<boolean> {
  return async (sessionId, name) => {
    const normalized = normalizeAgentSessionConversationName(name)
    const store = deps.getStore()
    const record = normalized === null ? null : store?.getRecord(sessionId)
    if (
      !store ||
      !record ||
      normalized === null ||
      deps.getSettings().nativeChatAutoName === false ||
      record.conversationNameSource === 'user' ||
      deps.isBotHome?.(record.location.workspaceId) === true ||
      deps.isWorkerChat?.(record) === true ||
      (!record.providerContextBoundary && deps.workerTaskTitle(record))
    ) {
      return false
    }
    const named = await store.compareAndSetConversationName(
      record.sessionId,
      normalized,
      undefined,
      record.providerContextBoundary?.operationId ?? null
    )
    if (named) {
      forget(record.sessionId)
      refresh(named.location.workspaceId, named.sessionId)
    }
    return named !== null
  }
}
