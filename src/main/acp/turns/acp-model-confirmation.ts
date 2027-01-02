import {
  agentSessionFailureFact,
  providerDiagnostic,
  withProviderDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import type { AgentSessionExecutionOptions } from '#shared/agent-session/options/protocol/agent-session-execution-options'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import { acpCommandName } from '#shared/agent-session/requests/acp-command-text'
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { acpCurrentModelAndEffort } from '../options/acp-model-menu'
import type { AcpTurnSend } from './acp-turn-dispatch-contract'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'

const MODEL_CHANGED_DETAIL =
  'the model changed before this could run. Try again to confirm the selected model'
const WINDOW_UNCONFIRMED_DETAIL =
  'the agent did not switch to the selected context window. Pick another size or try again'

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

function unconfirmedDetail(
  session: Pick<AcpStructuredSession, 'spec' | 'options' | 'turns'>,
  expectedModel: string | undefined,
  contextWindow: string | undefined
): string | null {
  if (session.turns?.steerCancel.is('recycling')) {
    return null
  }
  const target = expectedModel ?? session.options.currentModel()
  if (
    session.spec.dialect.requiresModelWrite &&
    target &&
    session.options.appliedInput.get('model') !== target
  ) {
    return MODEL_CHANGED_DETAIL
  }
  return contextWindow && session.options.owesContextWindow(contextWindow)
    ? WINDOW_UNCONFIRMED_DETAIL
    : null
}

/** Verifies the agent still confirms the model and context window right before dispatching a prompt. */
export function assertAcpConfirmedModel(
  session: Pick<AcpStructuredSession, 'spec' | 'options' | 'turns'>,
  expectedModel: string | undefined,
  contextWindow?: string
): void {
  const detail = unconfirmedDetail(session, expectedModel, contextWindow)
  if (detail) {
    throw modelConfirmationRejected(detail)
  }
}

/** Guard a queued steer at release, or follow a model picked by this prompt's own command. */
export function acpTurnModelGuard(
  session: Pick<AcpStructuredSession, 'spec' | 'options' | 'turns'>,
  expectedModel: string | undefined,
  input: { body: AgentJournalMessageItem; clientMessageId: string },
  contextWindow?: string
): Pick<AcpTurnSend, 'rejectBeforeStart' | 'commandSelection' | 'promptSelection'> {
  if (session.spec.agent === 'omp') {
    const name = acpCommandName(input.body)
    const command = name ? session.options.readCommands()?.find((c) => c.name === name) : undefined
    if (!name || command?.kind === 'skill') {
      return { promptSelection: () => session.options.ompPromptSelection(expectedModel) }
    }
    // Only a command the person sent selects a model, never one in mail or a chat app's message.
    const personal = !input.body.from && !input.body.origin
    if (command?.kind === 'command' && personal && session.turns.startsPromptNow) {
      return { commandSelection: watchCommandSelection(session.options, input.clientMessageId) }
    }
  }
  return {
    rejectBeforeStart: () => {
      const detail = unconfirmedDetail(session, expectedModel, contextWindow)
      return detail
        ? agentSessionFailureFact('providerRejected', {
            detail: providerDiagnostic(detail, 'person')
          })
        : null
    }
  }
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
