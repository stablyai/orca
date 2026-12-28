import {
  agentSessionFailureFact,
  providerDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import type { StructuredAgentSessionDispatchInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import type { AcpStructuredChild } from '../session/children/acp-structured-child'
import {
  acpEffortOption,
  acpSelectByCategory,
  acpSelectChoices
} from '../options/acp-select-choices'
import { modelConfirmationRejected } from './acp-model-confirmation'

// Hermes ACP lists provider:model. A bare CLI id may only select a row on the current provider.
export function hermesWorkerSelection(
  {
    spec,
    options,
    continuesChat,
    hasActiveWorkerDispatch
  }: Pick<AcpStructuredSession, 'spec' | 'options' | 'hasActiveWorkerDispatch'> &
    Pick<AcpStructuredChild, 'continuesChat'>,
  { body, executionOptions }: Pick<StructuredAgentSessionDispatchInput, 'body' | 'executionOptions'>
) {
  if (spec.agent !== 'hermes' || !executionOptions?.model) {
    return undefined
  }
  const { model: requested, effort } = executionOptions
  const select = acpSelectByCategory(options.configOptions, 'model')
  const current = select?.currentValue ?? ''
  const providerEnd = current.indexOf(':', current.startsWith('custom:') ? 'custom:'.length : 0)
  const provider = current.slice(0, providerEnd + 1)
  const listed = select && acpSelectChoices(select)
  const exact = listed?.some(({ value }) => value === requested)
  const bare = !exact || !requested.includes(':')
  // A queued send can capture the bare seed before the first task binds it.
  if (
    (body.from?.orchestration?.message !== 'task' || (continuesChat && bare)) &&
    (!provider || current !== provider + requested || options.appliedInput.get('model') !== current)
  ) {
    // A replacement child cannot resolve an unsaved bare seed against its own provider.
    if (bare && hasActiveWorkerDispatch?.()) {
      throw modelConfirmationRejected(
        'Hermes could not confirm the worker model. Choose a listed model and try again'
      )
    }
    return undefined
  }
  const model = exact ? requested : provider + requested
  if (!listed?.some(({ value }) => value === model)) {
    throw modelConfirmationRejected(
      'Hermes did not list this model for the active provider. Choose a listed model and try again'
    )
  }
  const mismatch = () => {
    if (acpSelectByCategory(options.configOptions, 'model')?.currentValue !== model) {
      return 'model'
    }
    if (
      effort &&
      (acpEffortOption(options.configOptions)?.currentValue !== effort ||
        !options.offersEffort(effort))
    ) {
      return 'effort'
    }
    return undefined
  }
  const stale = mismatch()
  if (stale) {
    options.invalidateInput(stale)
  }
  const detail = (key: string) =>
    `Hermes could not confirm the requested ${key}. Choose another ${key} and try again`
  return {
    selection: { ...executionOptions, model },
    seed:
      model !== requested && body.from?.orchestration?.message === 'task' ? requested : undefined,
    assertConfirmed() {
      const key = mismatch()
      if (key) {
        options.invalidateInput(key)
        throw modelConfirmationRejected(detail(key))
      }
      return options.reported()
    },
    rejectBeforeStart() {
      const key = mismatch()
      return key
        ? agentSessionFailureFact('providerRejected', {
            detail: providerDiagnostic(detail(key), 'person')
          })
        : null
    }
  }
}
