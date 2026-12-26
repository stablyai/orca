import {
  agentSessionFailureFact,
  providerDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import {
  admitStructuredAgentSessionInput,
  StructuredAgentSessionInputNotAdmitted,
  type StructuredAgentSessionAdmitFreshInput
} from '../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import type { AgentSessionDispatchOutcome } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { errorMessage } from '#shared/errors/error-message'
import { acpAgentName } from '../session/acp-structured-agent-definitions'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'

type RejectedDispatch = Extract<AgentSessionDispatchOutcome, { state: 'rejected' }>

/** Once the process exited, an unwritten message goes to a new child, after the old run has ended. */
export function assertAcpRunNotEnding(
  session: Pick<AcpStructuredSession, 'exitObservedAt' | 'ended'>
): void {
  if (session.exitObservedAt !== null && !session.ended) {
    throw new StructuredAgentSessionInputNotAdmitted(undefined, 'replaced')
  }
}

/** A check before the prompt was written failed, so the agent never saw the message. */
export function undeliveredAcpDispatch(
  session: Pick<AcpStructuredSession, 'spec'>,
  error: unknown
): RejectedDispatch {
  return {
    state: 'rejected',
    ...agentSessionFailureWords(
      agentSessionFailureFact('notDelivered', {
        neverReachedAgent: true,
        detail: providerDiagnostic(errorMessage(error), 'log')
      }),
      { surface: 'rejection', agentName: acpAgentName(session.spec.agent) }
    )
  }
}

/** Only for a send refused before its prompt was written. */
export function rejectedAcpDispatch(
  session: Pick<AcpStructuredSession, 'spec'> & {
    turns?: Pick<AcpStructuredSession['turns'], 'steerCancel'> | null
  }
): RejectedDispatch {
  const kind = session.turns?.steerCancel.is('recycled') ? 'notDelivered' : 'providerExited'
  return {
    state: 'rejected',
    ...agentSessionFailureWords(agentSessionFailureFact(kind, { neverReachedAgent: true }), {
      surface: 'rejection',
      agentName: acpAgentName(session.spec.agent)
    })
  }
}

/** What a send meets at a child that can take none; undefined while it can. */
export function lostAcpDispatch(
  session: AcpStructuredChild | undefined
): RejectedDispatch | undefined {
  // Only a hosted session's run takes time to end after its process exits.
  if (session?.spec.dialect.closesSession) {
    assertAcpRunNotEnding(session)
  }
  // Protocol loss prevents dispatch even before exit is proven.
  return session && session.journalClosed !== null ? rejectedAcpDispatch(session) : undefined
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
