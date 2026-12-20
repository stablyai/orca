import {
  agentSessionFailureFact,
  providerDiagnostic,
  withProviderDiagnostic,
  type SubmissionRejectionFact
} from '../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionExecutionOptions } from '../../../shared/agent-session/options/protocol/agent-session-execution-options'
import { isOpenCodeMode } from '../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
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

function unconfirmedOpenCodeModeRejection(
  session: Pick<AcpStructuredSession, 'spec' | 'options'>,
  expectedMode: string | undefined
): SubmissionRejectionFact | null {
  if (!session.spec.dialect.openCodeAgents || !isOpenCodeMode(expectedMode)) {
    return null
  }
  return session.options.read().current.openCodeAgents?.currentValue === expectedMode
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
  if (session.spec.dialect.openCodeAgents && isOpenCodeMode(expectedMode)) {
    assertAcpActiveOpenCodeMode(session, expectedMode)
  }
}

export function assertAcpActiveOpenCodeMode(
  session: Pick<AcpStructuredSession, 'options'>,
  expectedMode: string
): void {
  if (session.options.read().current.openCodeAgents?.currentValue !== expectedMode) {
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
  expectedModel: string | undefined,
  expectedMode?: string
): { rejectBeforeStart?: () => SubmissionRejectionFact | null } {
  return session.spec.dialect.requiresModelWrite || isOpenCodeMode(expectedMode)
    ? {
        rejectBeforeStart: () =>
          unconfirmedOpenCodeModeRejection(session, expectedMode) ??
          unconfirmedModelRejection(session, expectedModel)
      }
    : {}
}
