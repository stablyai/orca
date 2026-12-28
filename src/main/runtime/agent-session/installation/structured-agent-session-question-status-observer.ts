import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import type { StructuredAgentSessionRuntimeDeps as Deps } from './structured-agent-session-runtime-contract'
export const structuredQuestionStatusObserver =
  (deps: Deps, store: AgentSessionRecordStore): NonNullable<Deps['onSessionStatusChanged']> =>
  (summary, options) => {
    try {
      const location = deps.attentionDelivery && store.getConversation(summary.sessionId)?.location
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
