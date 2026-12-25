import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import {
  admitStructuredAgentSessionInput,
  StructuredAgentSessionInputNotAdmitted,
  type StructuredAgentSessionAdmitFreshInput
} from '../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import type { AgentSessionDispatchOutcome } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { acpAgentName } from '../session/acp-structured-agent-definitions'
import {
  acpGatewayChanged,
  type AcpStructuredSession
} from '../session/acp-structured-session-contract'

/** Only for a send refused before its prompt was written. */
export function rejectedAcpDispatch(
  session: Pick<AcpStructuredSession, 'spec'> & {
    turns?: Pick<AcpStructuredSession['turns'], 'steerCancel'> | null
  }
): Extract<AgentSessionDispatchOutcome, { state: 'rejected' }> {
  const kind = session.turns?.steerCancel.is('recycled') ? 'notDelivered' : 'providerExited'
  return {
    state: 'rejected',
    ...agentSessionFailureWords(agentSessionFailureFact(kind, { neverReachedAgent: true }), {
      surface: 'rejection',
      agentName: acpAgentName(session.spec.agent)
    })
  }
}

/** Commit under host admission while rejecting cleanly if the child ends or recycles mid-wait. */
export async function admitAcpDispatch(
  session: AcpStructuredSession,
  admit: StructuredAgentSessionAdmitFreshInput | undefined,
  isCurrent: () => boolean,
  commit: () => void,
  signal?: AbortSignal
): Promise<AgentSessionDispatchOutcome> {
  if (!isCurrent()) {
    return rejectedAcpDispatch(session)
  }
  try {
    await admitStructuredAgentSessionInput(admit, () => {
      if (acpGatewayChanged(session)) {
        throw new StructuredAgentSessionInputNotAdmitted(undefined, 'tools')
      }
      if (!session.turns.running) {
        session.lane.agentTurn.retireLostSession()
      }
      if (!isCurrent()) {
        throw new StructuredAgentSessionInputNotAdmitted(rejectedAcpDispatch(session))
      }
      commit()
    })
    return { state: 'admitted' }
  } catch (error) {
    if (
      error instanceof StructuredAgentSessionInputNotAdmitted &&
      error.outcome &&
      !signal?.aborted &&
      session.turns.steerCancel.is('recycled')
    ) {
      throw new StructuredAgentSessionInputNotAdmitted(rejectedAcpDispatch(session))
    }
    throw error
  }
}
