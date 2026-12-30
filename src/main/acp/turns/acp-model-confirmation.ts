import {
  agentSessionFailureFact,
  providerDiagnostic,
  withProviderDiagnostic,
  type SubmissionRejectionFact
} from '../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionExecutionOptions } from '../../../shared/agent-session/options/protocol/agent-session-execution-options'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import { acpCommandName } from '#shared/agent-session/requests/acp-command-text'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { acpCurrentModelAndEffort } from '../options/acp-model-menu'
import type { AcpTurnSend } from './acp-turn-dispatch-contract'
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

/** Guard a queued steer at release, or follow a model picked by this prompt's own command. */
export function acpTurnModelGuard(
  session: Pick<AcpStructuredSession, 'spec' | 'options' | 'turns'>,
  expectedModel: string | undefined,
  input: { body: AgentJournalMessageItem; clientMessageId: string }
): Pick<AcpTurnSend, 'rejectBeforeStart' | 'commandSelection'> {
  if (session.spec.dialect.requiresModelWrite) {
    return { rejectBeforeStart: () => unconfirmedModelRejection(session, expectedModel) }
  }
  if (
    session.spec.agent === 'omp' &&
    session.turns.startsPromptNow &&
    !input.body.from &&
    !input.body.origin
  ) {
    const name = acpCommandName(input.body)
    if (
      name &&
      session.options.readCommands()?.some((c) => c.kind === 'command' && c.name === name)
    ) {
      return { commandSelection: watchCommandSelection(session.options, input.clientMessageId) }
    }
  }
  return {}
}

// Compare against the prompt's starting values even if model and effort arrive in separate frames.
function watchCommandSelection(
  options: AcpStructuredSession['options'],
  clientMessageId: string
): AcpTurnSend['commandSelection'] {
  const before = options.settledSelection
  if (!before?.model) {
    return
  }
  const previous = {
    model: options.appliedInput.get('model') ?? before.model,
    effort: options.appliedInput.get('effort') ?? before.effort
  }
  const { selectedModel } = options
  let modelReported = false
  let effortReported = false
  return (config) => {
    if (!options.settledSelection) {
      return
    }
    const { model, effort } = acpCurrentModelAndEffort(options.dialect, config, null)
    if (!model || model === 'default') {
      return
    }
    const effortChanged = !!before.effort && !!effort && before.effort !== effort
    const replace =
      model !== before.model || (effortChanged && previous.model.endsWith(`:${before.effort}`))
    modelReported ||= replace
    effortReported ||= effortChanged
    if (!modelReported && !effortReported) {
      return
    }
    if (modelReported) {
      // A command that puts the model back leaves the selection as it was.
      options.selectedModel = replace ? model : selectedModel
    }
    if (replace) {
      options.appliedInput.delete('model')
    } else if (previous.model !== model) {
      options.adoptOwnWrite('model', previous.model, model)
    }
    if (effortReported) {
      options.appliedInput.delete('effort')
    }
    return {
      clientMessageId,
      previous,
      next: {
        ...(modelReported ? { model: replace ? model : previous.model } : {}),
        ...(effortReported && effort ? { effort } : {})
      }
    }
  }
}
