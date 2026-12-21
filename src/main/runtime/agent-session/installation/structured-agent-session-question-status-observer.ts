import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionHostDeps } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import type { StructuredAgentSessionRuntimeDeps } from './structured-agent-session-runtime-contract'

export function createStructuredAgentSessionStatusObserver(
  deps: Pick<
    StructuredAgentSessionRuntimeDeps,
    'attentionDelivery' | 'logger' | 'onSessionStatusChanged'
  >,
  store: Pick<AgentSessionRecordStore, 'getConversation' | 'getRecord'>
): { onSessionStatusChanged?: StructuredAgentSessionHostDeps['onSessionStatusChanged'] } {
  const statusObserver = deps.onSessionStatusChanged
  if (!statusObserver && !deps.attentionDelivery) {
    return {}
  }
  return {
    onSessionStatusChanged: (
      summary: AgentSessionStatusSummary,
      options: Parameters<NonNullable<StructuredAgentSessionHostDeps['onSessionStatusChanged']>>[1]
    ): void => {
      try {
        const location =
          store.getConversation(summary.sessionId)?.location ??
          store.getRecord(summary.sessionId)?.location
        if (deps.attentionDelivery && location) {
          deps.attentionDelivery.observeStatus(summary, location, options)
        }
      } catch (error) {
        deps.logger.warn('question attention status observation failed', {
          scope: 'question-attention',
          sessionId: summary.sessionId,
          error
        })
      }
      statusObserver?.(summary, options)
    }
  }
}
