import type {
  AgentSessionCancelResult,
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult
} from '../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import {
  mutateStructuredAgentSession,
  type StructuredAgentSessionMutationContext
} from './structured-agent-session-mutation-context'
import { cancelPlan } from './structured-agent-session-mutation-plans'
import { openForWrite } from './structured-agent-session-send-preparation'

// A named turn Stop interrupts only that turn; untargeted chat Stop keeps session wind-down.
// Adapters that cannot interrupt a turn without ending its child must leave that child running.
export function cancelStructuredAgentSessionNamedTurn(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  envelope: AgentSessionMutationEnvelope,
  turnId: string
): Promise<AgentSessionMutationResult<AgentSessionCancelResult>> {
  return mutateStructuredAgentSession(
    context,
    caller,
    envelope,
    cancelPlan({ envelope, turnId }),
    openForWrite(context, envelope)
  )
}
