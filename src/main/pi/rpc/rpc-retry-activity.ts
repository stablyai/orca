import {
  agentSessionFailureFact,
  providerDiagnostic,
  type AgentSessionFailureFact
} from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { piRpcFailureFact } from './prompts/rpc-provider-failure'

export function piRpcRetryActivity(frame: JsonlRpcRecord): ProviderTimelineEvent {
  return {
    type: 'activity',
    text:
      frame.type === 'auto_retry_start'
        ? agentSessionFailureWords(
            agentSessionFailureFact('providerRetrying', {
              detail:
                typeof frame.errorMessage === 'string'
                  ? providerDiagnostic(frame.errorMessage, 'person')
                  : undefined
            }),
            { agentName: 'Pi', surface: 'row' }
          ).text
        : null
  }
}

/** The failure Pi's auto_retry_end leaves on the turn; none once a retry succeeded. */
export function piRpcRetryFailure(
  frame: JsonlRpcRecord,
  previous?: AgentSessionFailureFact,
  relativeFrom?: number | null
): AgentSessionFailureFact | undefined {
  if (frame.success === true) {
    return undefined
  }
  if (typeof frame.finalError === 'string' && frame.finalError) {
    return piRpcFailureFact(frame.finalError, 'providerResponseFailed', false, relativeFrom)
  }
  return previous ?? piRpcFailureFact('Pi auto-retry failed', 'providerResponseFailed')
}
