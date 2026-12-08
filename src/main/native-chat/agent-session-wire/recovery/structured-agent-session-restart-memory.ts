import {
  admitLocalWorker,
  localWorkerPolicyEnabled
} from '../../../runtime/orchestration/local-worker-policy'
import {
  AgentSessionRefusalError,
  agentSessionRefusalFromReference
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  RestartContinuationSupersededError,
  type StructuredAgentSessionContinuationOutcome
} from './structured-agent-session-restart-continuation'

export async function waitForAutomaticChatResume(
  automatic: boolean | undefined,
  stillWanted: () => Promise<boolean>
): Promise<void> {
  if (automatic && localWorkerPolicyEnabled()) {
    await admitLocalWorker(false, undefined, async () => {
      if (!(await stillWanted())) {
        throw new RestartContinuationSupersededError()
      }
    })
  }
}

export function throwRestartContinuationRefusal({
  outcome,
  reason,
  refusal
}: StructuredAgentSessionContinuationOutcome): void {
  if (outcome === 'refused') {
    throw refusal
      ? new AgentSessionRefusalError(agentSessionRefusalFromReference(refusal, refusal.code))
      : new Error(reason ?? 'agent_session_continuation_refused')
  }
}
