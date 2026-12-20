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
import { isAgentSessionInteractionMode } from '../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import { AcpAgentError } from '../transport/acp-errors'
import { modelConfirmationRejected, openCodeModeToConfirm } from './acp-model-confirmation'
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
    const { requiresModelWrite } = session.spec.dialect
    const interactionMode = openCodeModeToConfirm(session, input.executionOptions?.interactionMode)
    if (!requiresModelWrite && !interactionMode) {
      return await session.turns.compact(input.command, guardCurrent)
    }
    const model = requiresModelWrite ? input.executionOptions?.model : undefined
    const allowBuiltInFallback =
      !requiresModelWrite &&
      !input.command.instructions &&
      isAgentSessionInteractionMode(interactionMode)
    const previous = allowBuiltInFallback ? confirmedBuiltIn(session) : undefined
    const prepared = await prepareAcpMessageOptions(
      session,
      { model, interactionMode },
      (key, value) => setOption({ sessionId: input.sessionId, fence: input.fence, key, value }),
      isCurrent
    ).catch((error: unknown) => {
      if (
        !allowBuiltInFallback ||
        !isAgentSessionOptionRejectedError(error) ||
        error.rejection ||
        error.refusalReason !== 'optionRejected' ||
        !isCurrent()
      ) {
        throw error
      }
      const active = confirmedBuiltIn(session)
      if (active) {
        return { applied: true, confirmedInteractionMode: active }
      }
      // Only an explicit refusal can leave the previous built-in usable for a bare /compact.
      if (!previous || !(error.cause instanceof AcpAgentError) || session.options.writing) {
        throw error
      }
      return {
        applied: true,
        fallback: { mode: previous, revision: session.options.writeRevision }
      }
    })
    if (!prepared.applied || !isCurrent()) {
      return rejectedAcpDispatch(session)
    }
    await acpControlsSettled(session)
    if (!isCurrent()) {
      return rejectedAcpDispatch(session)
    }
    return await session.turns.compact(input.command, () => {
      guardCurrent()
      if ('fallback' in prepared && prepared.fallback) {
        const { options } = session
        if (
          options.writing ||
          options.writeRevision !== prepared.fallback.revision ||
          options.read().current.openCodeAgents?.currentValue !== prepared.fallback.mode
        ) {
          throw modelConfirmationRejected('The active agent changed before compaction. Try again.')
        }
      } else {
        assertAcpDispatchOptions(session, prepared)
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

function confirmedBuiltIn(session: AcpStructuredSession) {
  const { options } = session
  const mode = options.read().current.openCodeAgents?.currentValue
  return isAgentSessionInteractionMode(mode) &&
    options.write('interactionMode', mode) &&
    !options.needsInteractionMode(mode)
    ? mode
    : undefined
}
