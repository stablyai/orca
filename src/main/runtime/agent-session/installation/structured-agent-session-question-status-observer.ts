import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import type { StructuredAgentSessionRuntimeDeps } from './structured-agent-session-runtime-contract'

export function structuredQuestionStatusObserver(
  deps: Pick<
    StructuredAgentSessionRuntimeDeps,
    'attentionDelivery' | 'onSessionStatusChanged' | 'logger'
  >,
  store: Pick<AgentSessionRecordStore, 'getConversation'>
): NonNullable<StructuredAgentSessionRuntimeDeps['onSessionStatusChanged']> {
  if (!deps.attentionDelivery) {
    return deps.onSessionStatusChanged ?? (() => {})
  }
  return (summary, options) => {
    try {
      const location = store.getConversation(summary.sessionId)?.location
      if (location) {
        deps.attentionDelivery?.observeStatus(summary, location, options)
      }
    } catch (error) {
      deps.logger.warn('question attention observation failed', {
        scope: 'question-attention',
        sessionId: summary.sessionId,
        error
      })
    }
    deps.onSessionStatusChanged?.(summary, options)
  }
}
