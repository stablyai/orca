import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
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
import { prepareAcpMessageOptions } from './acp-message-execution-options'
import { assertAcpConfirmedModel } from './acp-model-confirmation'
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
  const guardCompact = (): void => {
    if (!isCurrent()) {
      throw new StructuredAgentSessionInputNotAdmitted(rejectedAcpDispatch(session))
    }
    if (session.spec.dialect.compactCommandIsOptional) {
      const offered = session.options.readCommands()?.some(({ name }) => name === 'compact')
      // A room can fan out summary instructions to several members. That isn't a request
      // for each one to start a follow-up. Only offer it in a chat that advertises /compact.
      const followUp = session.spec.dialect.compactContinues && input.command.instructions
      const supported = followUp
        ? offered && !input.command.idle && !isBotGroupMemberSession(input.sessionId)
        : offered !== false
      if (supported) {
        return
      }
      throw new StructuredAgentSessionInputNotAdmitted({
        state: 'rejected',
        ...agentSessionFailureWords(agentSessionFailureFact('commandUnavailable'), {
          surface: 'rejection',
          agentName: acpAgentName(session.spec.agent)
        })
      })
    }
  }
  try {
    if (!session.spec.dialect.requiresModelWrite) {
      return await session.turns.compact(input.command, guardCompact)
    }
    const modelOnly = input.executionOptions?.model
      ? { model: input.executionOptions.model }
      : undefined
    const prepared = await prepareAcpMessageOptions(
      session,
      modelOnly,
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
      guardCompact()
      assertAcpConfirmedModel(session, prepared.confirmedModel)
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
