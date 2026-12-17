import {
  agentSessionFailureFact,
  providerDiagnostic,
  withProviderDiagnostic,
  type SubmissionRejectionFact
} from '../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionExecutionOptions } from '../../../shared/agent-session/options/protocol/agent-session-execution-options'
import type { AgentSessionInteractionMode } from '../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import { acpSelectByCategory, acpSelectChoices } from '../options/acp-select-choices'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'

const MODEL_CHANGED_DETAIL =
  'the model changed before this could run. Try again to confirm the selected model'
const INTERACTION_MODE_CHANGED_DETAIL =
  'the interaction mode changed before this could run. Try again to confirm the selected mode'

export type ConfirmedAcpOptions = {
  confirmedModel?: string
  confirmedInteractionMode?: AgentSessionInteractionMode
}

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

/** Whether the live mode select exactly reports the requested native Build/Plan mode. */
export function acpInteractionModeConfirmed(
  session: Pick<AcpStructuredSession, 'spec' | 'options'>,
  expectedMode: AgentSessionInteractionMode
): boolean {
  const modes = session.spec.dialect.interactionModes
  if (!modes) {
    return expectedMode === 'default'
  }
  const modeOption = acpSelectByCategory(session.options.configOptions, 'mode')
  if (!modeOption) {
    return false
  }
  const expectedNative = modes[expectedMode]
  return (
    modeOption.currentValue === expectedNative &&
    acpSelectChoices(modeOption).some((choice) => choice.value === expectedNative)
  )
}

function unconfirmedInteractionModeRejection(
  session: Pick<AcpStructuredSession, 'spec' | 'options' | 'turns'>,
  expectedMode: AgentSessionInteractionMode | undefined
): SubmissionRejectionFact | null {
  if (!expectedMode || session.turns?.steerCancel.is('recycling')) {
    return null
  }
  return acpInteractionModeConfirmed(session, expectedMode)
    ? null
    : agentSessionFailureFact('providerRejected', {
        detail: providerDiagnostic(INTERACTION_MODE_CHANGED_DETAIL, 'person')
      })
}

/** Verifies native model and interaction-mode confirmation right before dispatching a prompt. */
export function assertAcpConfirmedOptions(
  session: Pick<AcpStructuredSession, 'spec' | 'options' | 'turns'>,
  expected: ConfirmedAcpOptions
): void {
  if (unconfirmedModelRejection(session, expected.confirmedModel)) {
    throw modelConfirmationRejected(MODEL_CHANGED_DETAIL)
  }
  if (unconfirmedInteractionModeRejection(session, expected.confirmedInteractionMode)) {
    throw modelConfirmationRejected(INTERACTION_MODE_CHANGED_DETAIL)
  }
}

/** Guard attached to queued sends so release rechecks confirmations after an active turn ends. */
export function acpTurnGuard(
  session: Pick<AcpStructuredSession, 'spec' | 'options' | 'turns'>,
  expected: ConfirmedAcpOptions
): { rejectBeforeStart?: () => SubmissionRejectionFact | null } {
  const checksModel = session.spec.dialect.requiresModelWrite
  const checksMode = expected.confirmedInteractionMode !== undefined
  return checksModel || checksMode
    ? {
        rejectBeforeStart: () =>
          (checksModel ? unconfirmedModelRejection(session, expected.confirmedModel) : null) ??
          unconfirmedInteractionModeRejection(session, expected.confirmedInteractionMode)
      }
    : {}
}
