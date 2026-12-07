import type { StructuredAgentSessionConversationNaming } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import {
  neverThrowingStructuredAgentSessionLogger,
  type StructuredAgentSessionLogger
} from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'

/** A rename made inside an agent names the chat as an Orca rename would. Takes the unwrapped
 *  naming: the agent already holds the name, so nothing is pushed back to echo again. */
export function nameChatFromProviderRename(deps: {
  source: string
  naming: StructuredAgentSessionConversationNaming | undefined
  logger: StructuredAgentSessionLogger
  hasUserName?: (sessionId: string) => boolean
}): (sessionId: string, name: string, options?: { preserveUserName?: boolean }) => void {
  const logger = neverThrowingStructuredAgentSessionLogger(deps.logger)
  return (sessionId, name, options) => {
    if (options?.preserveUserName && deps.hasUserName?.(sessionId)) {
      return
    }
    const expectation = options?.preserveUserName ? { expectedNameSource: null } : undefined
    deps.naming
      ?.setUserName(sessionId, name, 'rename', undefined, expectation)
      .catch((error: unknown) => {
        logger.warn(`saving the name from a ${deps.source} rename failed`, {
          scope: 'conversation-name',
          sessionId,
          error
        })
      })
  }
}

export function nameChatFromClaudeRename(deps: {
  naming: StructuredAgentSessionConversationNaming | undefined
  logger: StructuredAgentSessionLogger
}): (sessionId: string, name: string) => void {
  return nameChatFromProviderRename({ ...deps, source: 'Claude' })
}

/** Wires ACP title change propagation and provider-scoped baseline persistence onto the record store. */
export function acpConversationTitleSyncDeps(deps: {
  source: string
  store: Pick<AgentSessionRecordStore, 'getRecord' | 'updateRecord'>
  naming: StructuredAgentSessionConversationNaming | undefined
  logger: StructuredAgentSessionLogger
}) {
  const logger = neverThrowingStructuredAgentSessionLogger(deps.logger)
  return {
    onTitleChanged: nameChatFromProviderRename({
      source: deps.source,
      naming: deps.naming,
      logger,
      hasUserName: (sessionId) => deps.store.getRecord(sessionId)?.conversationNameSource === 'user'
    }),
    providerTitle: {
      read: (sessionId: string, providerSessionId: string) => {
        const stored = deps.store.getRecord(sessionId)?.providerConversationTitle
        return stored?.providerSessionId === providerSessionId ? stored.title : undefined
      },
      write: (sessionId: string, providerSessionId: string, title: string) => {
        void deps.store
          .updateRecord(sessionId, {
            kind: 'provider-title',
            title: { providerSessionId, title },
            now: Date.now()
          })
          .catch((error) => {
            logger.warn('saving the provider conversation title failed', {
              scope: 'conversation-name',
              sessionId,
              error
            })
          })
      }
    }
  }
}
