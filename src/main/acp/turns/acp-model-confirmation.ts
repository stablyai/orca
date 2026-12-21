import {
  agentSessionFailureFact,
  providerDiagnostic,
  withProviderDiagnostic,
  type SubmissionRejectionFact
} from '../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionExecutionOptions } from '../../../shared/agent-session/options/protocol/agent-session-execution-options'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import {
  acpLatestPermissionPick,
  acpRunningPermission,
  type LivePermissionSession
} from '../options/acp-live-permission-mode'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'

const MODEL_CHANGED_DETAIL =
  'the model changed before this could run. Try again to confirm the selected model'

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

/** Verifies native model confirmation still holds right before dispatching a prompt. */
export function assertAcpConfirmedModel(
  session: Pick<AcpStructuredSession, 'spec' | 'options' | 'turns'>,
  expectedModel: string | undefined
): void {
  if (unconfirmedModelRejection(session, expectedModel)) {
    throw modelConfirmationRejected(MODEL_CHANGED_DETAIL)
  }
}

/** Rechecks a queued steer before it runs: its model, and that the agent still runs in the mode the
 *  steer was admitted under, or the one picked since. */
export function acpTurnModelGuard(
  session: Pick<AcpStructuredSession, 'spec' | 'options' | 'turns'> & LivePermissionSession,
  expectedModel: string | undefined
): { rejectBeforeStart: () => SubmissionRejectionFact | null } {
  const admitted = acpRunningPermission(session)
  return {
    rejectBeforeStart: () =>
      session.spec.permissionModeConfig &&
      acpRunningPermission(session) !== (acpLatestPermissionPick(session) ?? admitted)
        ? agentSessionFailureFact('notDelivered', { neverReachedAgent: true })
        : unconfirmedModelRejection(session, expectedModel)
  }
}
