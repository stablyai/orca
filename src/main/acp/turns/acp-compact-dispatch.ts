import {
  isOpenCodeMode,
  isAgentSessionInteractionMode
} from '../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import type {
  AgentSessionCommandAdmission,
  StructuredAgentSessionAdapter
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  agentSessionFailureFact,
  providerDiagnosticOf
} from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import { StructuredAgentSessionInputNotAdmitted } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { isAgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import { acpAgentName } from '../session/acp-structured-agent-definitions'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { acpControlsSettled } from '../options/acp-session-option-write'
import { assertAcpDispatchOptions, prepareAcpMessageOptions } from './acp-message-execution-options'
import { assertAcpActiveOpenCodeMode } from './acp-model-confirmation'
import { rejectedAcpDispatch } from './acp-dispatch-rejection'

export async function compactAcpSession(
  session: AcpStructuredSession,
  input: Parameters<NonNullable<StructuredAgentSessionAdapter['compact']>>[0],
  setOption: StructuredAgentSessionAdapter['setOption'],
  sessions: ReadonlyMap<string, AcpStructuredChild>
): Promise<AgentSessionCommandAdmission> {
  await acpControlsSettled(session)
  const isCurrent = () =>
    sessions.get(input.sessionId) === session &&
    session.journalClosed === null &&
    !session.closeRequested &&
    session.failureClose === null &&
    !session.connection.closed &&
    !session.connection.exited
  if (!isCurrent()) {
    return rejectedAcpDispatch(session)
  }
  const guardCurrent = (): void => {
    if (!isCurrent()) {
      throw new StructuredAgentSessionInputNotAdmitted(rejectedAcpDispatch(session))
    }
  }
  try {
    const { requiresModelWrite, openCodeAgents } = session.spec.dialect
    const requested = input.executionOptions?.interactionMode
    const interactionMode =
      openCodeAgents &&
      (isOpenCodeMode(requested) ||
        (isAgentSessionInteractionMode(requested) &&
          session.options.write('interactionMode', requested)))
        ? requested
        : undefined
    if (!requiresModelWrite && !interactionMode) {
      return await session.turns.compact(input.command, guardCurrent)
    }
    const model = requiresModelWrite ? input.executionOptions?.model : undefined
    const prepared = await prepareAcpMessageOptions(
      session,
      { model, interactionMode },
      (key, value) => setOption({ sessionId: input.sessionId, fence: input.fence, key, value }),
      isCurrent
    )
    if (!prepared.applied || !isCurrent()) {
      return rejectedAcpDispatch(session)
    }
    await acpControlsSettled(session)
    if (!isCurrent()) {
      return rejectedAcpDispatch(session)
    }
    return await session.turns.compact(input.command, () => {
      guardCurrent()
      assertAcpDispatchOptions(session, prepared)
      if (isAgentSessionInteractionMode(interactionMode)) {
        assertAcpActiveOpenCodeMode(session, interactionMode)
      }
    })
  } catch (error) {
    if (error instanceof StructuredAgentSessionInputNotAdmitted && error.outcome) {
      return error.outcome
    }
    if (!isAgentSessionOptionRejectedError(error)) {
      throw error
    }
    return {
      state: 'rejected',
      ...agentSessionFailureWords(
        error.rejection ??
          agentSessionFailureFact('providerRejected', { detail: providerDiagnosticOf(error) }),
        { surface: 'rejection', agentName: acpAgentName(session.spec.agent) }
      )
    }
  }
}
