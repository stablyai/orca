import { normalizeAgentSessionConversationName } from '../../../shared/agent-session/conversation-naming/agent-session-conversation-name'
import { keepsAutomaticGeneration } from './structured-chat-automatic-generation'
import type { StructuredChatNamingDeps } from './structured-chat-naming-types'

export function createStructuredChatProviderNamer(
  deps: Pick<
    StructuredChatNamingDeps,
    'getStore' | 'getSettings' | 'workerTaskTitle' | 'isWorkerChat' | 'isBotHomeChat'
  >,
  forget: (sessionId: string) => void,
  refresh: (workspaceId: string, sessionId: string) => void
): (sessionId: string, name: string) => Promise<boolean> {
  return async (sessionId, name) => {
    const normalized = normalizeAgentSessionConversationName(name)
    const store = deps.getStore()
    const record = normalized === null ? null : store?.getRecord(sessionId)
    if (!store || !record || normalized === null) {
      return false
    }
    const settings = deps.getSettings()
    if (
      settings.nativeChatAutoName === false ||
      // An early provider title would also prevent eligible automatic generation from starting.
      keepsAutomaticGeneration(settings, record) ||
      record.conversationNameSource === 'user' ||
      deps.isBotHomeChat?.(record) === true ||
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
