import {
  agentSessionFailureFact,
  providerDiagnostic,
  withProviderDiagnostic,
  type SubmissionRejectionFact
} from '../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionExecutionOptions } from '../../../shared/agent-session/options/protocol/agent-session-execution-options'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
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

function unconfirmedSelectionDetail(
  session: Pick<AcpStructuredSession, 'spec' | 'options' | 'turns'>,
  expectedModel: string | undefined,
  expectedEffort?: string,
  previousModel?: string | null
): string | null {
  if (session.turns?.steerCancel.is('recycling')) {
    return null
  }
  if (session.spec.dialect.requiresExactSelection) {
    if (session.options.needsExplicitModel && !expectedModel) {
      return 'the previous selection is unconfirmed. Pick a model and send again'
    }
    const current = session.options.currentValues()
    for (const [key, value] of [
      ['model', expectedModel],
      ['effort', expectedEffort]
    ] as const) {
      if (value !== undefined && current[key] !== value) {
        session.options.invalidateInput(key)
        if (previousModel !== undefined && current.model !== previousModel) {
          session.options.needsExplicitModel = true
        }
        return `the chat could not confirm ${key} ${value}. Choose another ${key} and send again`
      }
    }
  }
  if (session.spec.dialect.requiresModelWrite) {
    const target = expectedModel ?? session.options.currentModel()
    if (target && session.options.appliedInput.get('model') !== target) {
      return MODEL_CHANGED_DETAIL
    }
  }
  return null
}

function unconfirmedModelRejection(
  ...selection: Parameters<typeof unconfirmedSelectionDetail>
): SubmissionRejectionFact | null {
  const detail = unconfirmedSelectionDetail(...selection)
  if (detail) {
    return agentSessionFailureFact('providerRejected', {
      detail: providerDiagnostic(detail, 'person')
    })
  }
  // An earlier queued steer may have failed after this selection was prepared.
  const [session, model] = selection
  if (
    model &&
    session.spec.dialect.requiresExactSelection &&
    !session.turns?.steerCancel.is('recycling')
  ) {
    session.options.needsExplicitModel = false
  }
  return null
}

/** Verifies native selection confirmation still holds right before dispatching a prompt. */
export function assertAcpConfirmedModel(
  ...selection: Parameters<typeof unconfirmedSelectionDetail>
): void {
  const detail = unconfirmedSelectionDetail(...selection)
  if (detail) {
    throw modelConfirmationRejected(detail)
  }
}

/** Guard attached to queued steers so release rechecks selection confirmation after an active turn ends. */
export function acpTurnModelGuard(...selection: Parameters<typeof unconfirmedSelectionDetail>): {
  rejectBeforeStart?: () => SubmissionRejectionFact | null
} {
  const [session] = selection
  return session.spec.dialect.requiresModelWrite || session.spec.dialect.requiresExactSelection
    ? { rejectBeforeStart: () => unconfirmedModelRejection(...selection) }
    : {}
}
