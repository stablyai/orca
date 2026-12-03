import type { SubmissionRejectionFact } from '../../../shared/agent-session/failures/agent-session-failure'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpAgentError } from '../transport/acp-errors'
import { acpPromptRejection } from './acp-prompt-failure'
import type { AcpStructuredTurnsDeps } from './acp-turn-dispatch-contract'

/** How an agent's error for a prompt settles: a refusal before its turn opened rejects the send;
 *  any other error fails the turn. `modelRefusal` also retires the proof of a model the agent
 *  turned out not to have. */
export function settleAcpAgentPromptError(
  deps: Pick<AcpStructuredTurnsDeps, 'dialect' | 'lane' | 'now' | 'modelRefusal'>,
  clientMessageId: string,
  error: AcpAgentError
): { rejection: SubmissionRejectionFact } | { events: ProviderTimelineEvent[] } {
  const { translator } = deps.lane
  const at = deps.now()
  const rateLimited = deps.dialect?.promptFailure?.(error, at)?.stopReason === 'rate_limit'
  const noModel = deps.modelRefusal?.(error)
  if (!rateLimited) {
    const refusal = translator.promptRefused(clientMessageId, error)
    if (refusal !== null) {
      const signedOut = translator.authenticationRequired(error)
      return {
        rejection: acpPromptRejection(refusal, signedOut, noModel, deps.dialect?.signInAccount)
      }
    }
  }
  return { events: translator.promptFailed(clientMessageId, error, at) }
}
