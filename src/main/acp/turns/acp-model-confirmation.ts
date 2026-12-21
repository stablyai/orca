import {
  agentSessionFailureFact,
  providerDiagnostic,
  withProviderDiagnostic,
  type SubmissionRejectionFact
} from '../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionExecutionOptions } from '../../../shared/agent-session/options/protocol/agent-session-execution-options'
import {
  isOpenCodeMode,
  isAgentSessionInteractionMode
} from '../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'

const MODEL_CHANGED_DETAIL =
  'the model changed before this could run. Try again to confirm the selected model'
const OPENCODE_MODE_CHANGED_DETAIL =
  'the selected OpenCode agent could not be confirmed. Choose an available agent and send again'

export function modelConfirmationRejected(detail: string): AgentSessionOptionRejectedError {
  return withProviderDiagnostic(
    new AgentSessionOptionRejectedError(detail),
    providerDiagnostic(detail, 'person')
  )
}

/** Fills the live session model on dialects whose reported model needs native confirmation. */
export function withRequiredAcpModel(
  session: Pick<AcpStructuredSession, 'spec' | 'options' | 'turns'>,
  requested: AgentSessionExecutionOptions | undefined
): AgentSessionExecutionOptions | undefined {
  if (!session.spec.dialect.requiresModelWrite || session.turns?.steerCancel.is('recycling')) {
    return requested
  }
  if (requested?.model !== undefined) {
    return requested
  }
  const current = session.options.currentModel()
  return current ? { ...requested, model: current } : requested
}

function unconfirmedModelRejection(
  session: Pick<AcpStructuredSession, 'spec' | 'options' | 'turns'>,
  expectedModel: string | undefined
): SubmissionRejectionFact | null {
  if (!session.spec.dialect.requiresModelWrite || session.turns?.steerCancel.is('recycling')) {
    return null
  }
  const target = expectedModel ?? session.options.currentModel()
  return target && session.options.appliedInput.get('model') !== target
    ? agentSessionFailureFact('providerRejected', {
        detail: providerDiagnostic(MODEL_CHANGED_DETAIL, 'person')
      })
    : null
}

export function openCodeModeToConfirm(
  session: Pick<AcpStructuredSession, 'spec' | 'options'>,
  mode: string | undefined
): string | undefined {
  if (!session.spec.dialect.openCodeAgents) {
    return undefined
  }
  return isOpenCodeMode(mode) ||
    (isAgentSessionInteractionMode(mode) && session.options.write('interactionMode', mode))
    ? mode
    : undefined
}

function unconfirmedOpenCodeModeRejection(
  session: Pick<AcpStructuredSession, 'spec' | 'options'>,
  expectedMode: string | undefined
): SubmissionRejectionFact | null {
  if (!session.spec.dialect.openCodeAgents || expectedMode === undefined) {
    return null
  }
  return session.options.write('interactionMode', expectedMode) &&
    !session.options.needsInteractionMode(expectedMode)
    ? null
    : agentSessionFailureFact('providerRejected', {
        detail: providerDiagnostic(OPENCODE_MODE_CHANGED_DETAIL, 'person')
      })
}

/** Verifies native model confirmation still holds right before dispatching a prompt. */
export function assertAcpConfirmedModel(
  session: Pick<AcpStructuredSession, 'spec' | 'options' | 'turns'>,
  expectedModel: string | undefined
): void {
  if (unconfirmedModelRejection(session, expectedModel)) {
    throw modelConfirmationRejected(MODEL_CHANGED_DETAIL)
  }
}

export function assertAcpConfirmedOpenCodeMode(
  session: Pick<AcpStructuredSession, 'spec' | 'options'>,
  expectedMode: string | undefined
): void {
  if (unconfirmedOpenCodeModeRejection(session, expectedMode)) {
    throw modelConfirmationRejected(OPENCODE_MODE_CHANGED_DETAIL)
  }
}

export function assertAcpConfirmedExecutionOptions(
  session: Pick<AcpStructuredSession, 'spec' | 'options' | 'turns'>,
  expectedModel: string | undefined,
  expectedMode: string | undefined
): void {
  assertAcpConfirmedModel(session, expectedModel)
  assertAcpConfirmedOpenCodeMode(session, expectedMode)
}

/** Guard attached to queued steers so release rechecks model confirmation after an active turn ends. */
export function acpTurnModelGuard(
  session: Pick<AcpStructuredSession, 'spec' | 'options' | 'turns'>,
  expected: { confirmedModel?: string; confirmedInteractionMode?: string }
): { rejectBeforeStart?: () => SubmissionRejectionFact | null } {
  return session.spec.dialect.requiresModelWrite ||
    (session.spec.dialect.openCodeAgents && expected.confirmedInteractionMode !== undefined)
    ? {
        rejectBeforeStart: () =>
          unconfirmedOpenCodeModeRejection(session, expected.confirmedInteractionMode) ??
          unconfirmedModelRejection(session, expected.confirmedModel)
      }
    : {}
}
