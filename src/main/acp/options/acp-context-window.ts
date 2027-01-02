// A chat's context window choice: a config select (Cursor, CodeBuddy, Copilot), or sizes in each
// model's `_meta` taken back with the model write (Grok).

import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AcpDialect, AcpModelContextWindows } from '../acp-dialects/acp-dialect'
import type {
  ModelInfo,
  SessionConfigOption,
  SessionModelState
} from '../generated/acp-protocol.generated'
import { acpSelectByCategory, acpSelectChoices } from './acp-select-choices'

type ContextWindowDialect = Pick<AcpDialect, 'contextWindows' | 'contextWindowConfigId'>
type ListedSizes = Pick<AgentSessionModelOption, 'contextWindows' | 'defaultContextWindow'>

/** A catalog row's sizes; empty says the model has no choice, where absent says nobody looked. */
export function acpListedContextWindows(
  sizes: AcpModelContextWindows | undefined
): Required<Pick<ListedSizes, 'contextWindows'>> & ListedSizes {
  return {
    contextWindows: sizes?.sizes ?? [],
    ...(sizes?.defaultSize ? { defaultContextWindow: sizes.defaultSize } : {})
  }
}

export function acpModelContextWindows(
  dialect: ContextWindowDialect,
  model: ModelInfo | undefined
): ListedSizes {
  return model && dialect.contextWindows
    ? acpListedContextWindows(dialect.contextWindows.read(model))
    : {}
}

/** The agent's size select for the model its config options describe. */
export function acpContextWindowSelect(
  dialect: ContextWindowDialect,
  configOptions: readonly SessionConfigOption[]
): (AcpModelContextWindows & { running: string; configId: string }) | undefined {
  const option = configOptions.find(({ id }) => id === dialect.contextWindowConfigId)
  if (option?.type !== 'select') {
    return undefined
  }
  const sizes = acpSelectChoices(option).map(({ value, name }) => ({ value, label: name }))
  return sizes.length > 1
    ? { sizes, defaultSize: option.currentValue, running: option.currentValue, configId: option.id }
    : undefined
}

function runningModel(
  configOptions: readonly SessionConfigOption[],
  state: SessionModelState | null
): ModelInfo | undefined {
  const id = acpSelectByCategory(configOptions, 'model')?.currentValue ?? state?.currentModelId
  return state?.availableModels.find(({ modelId }) => modelId === id)
}

/** The size the running model runs, where the agent says so; undefined while that is its own. */
export function acpRunningContextWindow(
  dialect: ContextWindowDialect,
  configOptions: readonly SessionConfigOption[],
  state: SessionModelState | null
): string | undefined {
  const model = runningModel(configOptions, state)
  return (
    acpContextWindowSelect(dialect, configOptions)?.running ??
    (model && dialect.contextWindows?.read(model)?.picked)
  )
}

/** Whether the running model lists the size but runs, or may run, another one. Once a size was asked
 *  for, an agent that has not named one may run any. */
export function acpOwesContextWindow(
  dialect: ContextWindowDialect,
  configOptions: readonly SessionConfigOption[],
  state: SessionModelState | null,
  value: string,
  asked: boolean
): boolean {
  const model = runningModel(configOptions, state)
  const running =
    acpRunningContextWindow(dialect, configOptions, state) ??
    (model && !asked ? dialect.contextWindows?.read(model)?.defaultSize : undefined)
  return running !== value && acpContextWindowWrite(dialect, configOptions, state, value) !== null
}

type AcpContextWindowWrite =
  | { method: 'config'; configId: string; value: string }
  | { method: 'model'; modelId: string; contextWindow: string }

/** Null where the running model does not list the size: the agent refuses it, failing the send. */
export function acpContextWindowWrite(
  dialect: ContextWindowDialect,
  configOptions: readonly SessionConfigOption[],
  state: SessionModelState | null,
  value: string
): AcpContextWindowWrite | null {
  const lists = (sizes: AcpModelContextWindows | undefined) =>
    sizes?.sizes.some((size) => size.value === value) === true
  const select = acpContextWindowSelect(dialect, configOptions)
  if (select) {
    return lists(select) ? { method: 'config', configId: select.configId, value } : null
  }
  const model = runningModel(configOptions, state)
  return model && lists(dialect.contextWindows?.read(model))
    ? { method: 'model', modelId: model.modelId, contextWindow: value }
    : null
}
