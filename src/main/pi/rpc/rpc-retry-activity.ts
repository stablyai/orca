import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { piRpcFailureFact } from './prompts/rpc-prompt-delivery'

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
export function piRpcRetryFailure(frame: JsonlRpcRecord) {
  return frame.success === true
    ? undefined
    : piRpcFailureFact(
        (typeof frame.finalError === 'string' && frame.finalError) || 'Pi auto-retry failed',
        'providerResponseFailed'
      )
}
