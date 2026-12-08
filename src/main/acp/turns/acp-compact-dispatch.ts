import type {
  AgentSessionCommandAdmission,
  StructuredAgentSessionAdapter
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  agentSessionFailureFact,
  providerDiagnosticOf
} from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import { isAgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { acpControlsSettled } from '../options/acp-session-option-write'
import { applyAcpMessageOptions } from './acp-message-execution-options'
import { rejectedAcpDispatch } from './acp-dispatch-rejection'

export async function compactAcpSession(
  session: AcpStructuredSession,
  input: Parameters<NonNullable<StructuredAgentSessionAdapter['compact']>>[0],
  setOption: StructuredAgentSessionAdapter['setOption'],
  sessions: ReadonlyMap<string, AcpStructuredChild>
): Promise<AgentSessionCommandAdmission> {
  await acpControlsSettled(session)
  if (session.spec.dialect.requiresModelWrite) {
    const isCurrent = () =>
      sessions.get(input.sessionId) === session &&
      session.journalClosed === null &&
      !session.closeRequested
    if (!isCurrent()) {
      return rejectedAcpDispatch(session)
    }
    try {
      const applied = await applyAcpMessageOptions(
        session,
        input.executionOptions,
        (key, value) => setOption({ sessionId: input.sessionId, fence: input.fence, key, value }),
        isCurrent
      )
      if (!applied || !isCurrent()) {
        return rejectedAcpDispatch(session)
      }
    } catch (error) {
      if (!isAgentSessionOptionRejectedError(error)) {
        throw error
      }
      return {
        state: 'rejected',
        ...agentSessionFailureWords(
          error.rejection ??
            agentSessionFailureFact('providerRejected', { detail: providerDiagnosticOf(error) }),
          { surface: 'rejection' }
        )
      }
    }
  }
  return session.turns.compact(input.command)
}
