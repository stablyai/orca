import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import {
  admitStructuredAgentSessionInput,
  StructuredAgentSessionInputNotAdmitted,
  type StructuredAgentSessionAdmitFreshInput
} from '../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import type {
  AgentSessionDispatchOutcome,
  StructuredAgentSessionAdapter
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { ContentBlock } from '../generated/acp-protocol.generated'
import { acpDispatchPromptWithMcpAppContext } from '../mcp-apps/acp-mcp-apps'
import { acpAgentName } from '../session/acp-structured-agent-definitions'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'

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

/** Prepares prompt blocks (with any pending MCP App context) and verifies the child is still live. */
export async function prepareAcpDispatch(
  session: AcpStructuredSession,
  input: Parameters<StructuredAgentSessionAdapter['dispatch']>[0],
  isCurrent: () => boolean
): Promise<
  | { prompt: ContentBlock[]; delivered?: () => void }
  | Extract<AgentSessionDispatchOutcome, { state: 'rejected' }>
> {
  const built = await acpDispatchPromptWithMcpAppContext(
    input.sessionId,
    input.body,
    session,
    input.prependedContext
  )
  if (!('prompt' in built)) {
    return { state: 'rejected', ...built }
  }
  if (!isCurrent()) {
    return rejectedAcpDispatch(session)
  }
  input.signal?.throwIfAborted()
  input.onInputPreparation?.()
  return built
}

/** Commit under host admission while rejecting cleanly if the child ends or recycles mid-wait. */
export async function admitAcpDispatch(
  session: AcpStructuredSession,
  admit: StructuredAgentSessionAdmitFreshInput | undefined,
  isCurrent: () => boolean,
  commit: () => void,
  signal?: AbortSignal,
  onAdmitted?: () => void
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
    onAdmitted?.()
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
