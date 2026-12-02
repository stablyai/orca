import {
  acpEffortOption,
  acpInteractionModeValue,
  acpListedModels,
  acpSelectChoices
} from './acp-select-choices'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { AgentSessionOptionChoice } from '../../../shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AgentSessionOptionsResult } from '../../../shared/agent-session/options/protocol/agent-session-options-result'
import type { SessionConfigOption, SessionModelState } from '../generated/acp-protocol.generated'

type SelectOption = Extract<SessionConfigOption, { type: 'select' }>

/** Native choices never establish an unobserved model's capability or configured default. */
export function acpModelMenuModels(input: {
  dialect: Pick<AcpDialect, 'modelEfforts' | 'familyEfforts'>
  modelOption: SelectOption | null
  effortOption: SelectOption | null
  state: SessionModelState | null
  currentModel: string | undefined
}): AgentSessionModelOption[] {
  const { dialect, modelOption, effortOption, state, currentModel } = input
  const sessionEfforts: AgentSessionOptionChoice[] = effortOption
    ? acpSelectChoices(effortOption).map((choice) => ({
        value: choice.value,
        label: choice.name,
        ...(choice.description ? { description: choice.description } : {})
      }))
    : []
  return acpListedModels(modelOption, state).map((model) => {
    const info = state?.availableModels.find((entry) => entry.modelId === model.id)
    // The running model's live menu outranks variants advertised for its family.
    const modelEfforts = info ? dialect.modelEfforts?.(info) : undefined
    const advertised =
      modelEfforts ??
      (model.id === currentModel
        ? undefined
        : dialect.familyEfforts?.(model.id, state?.availableModels ?? []))
    // A current-session menu supplies no negative evidence about an unobserved model.
    const sessionMenu =
      model.id === currentModel
        ? { efforts: sessionEfforts }
        : (modelOption || effortOption) && !advertised
          ? { efforts: [], effortsKnown: false as const }
          : { efforts: [] }
    return {
      ...model,
      isDefault: false,
      // Fall back to the running session's menu when the advertised menu is empty.
      ...(advertised && (advertised.efforts.length > 0 || model.id !== currentModel)
        ? advertised
        : sessionMenu),
      ...(advertised?.declaredDefaultEffort !== undefined
        ? { declaredDefaultEffort: advertised.declaredDefaultEffort }
        : {})
    }
  })
}

/** The agent's Fast option as Orca's toggle, for the running model only. */
export function withFastModeOption<T extends Pick<AgentSessionOptionsResult, 'models' | 'current'>>(
  menu: T,
  fast: { currentValue: string } | null
): T & Pick<AgentSessionOptionsResult, 'fastModeSupport'> {
  if (!fast) {
    return menu
  }
  return {
    ...menu,
    fastModeSupport: { supported: true },
    models: menu.models.map((model) =>
      model.id === menu.current.model ? { ...model, supportsFastMode: true } : model
    ),
    current: {
      ...menu.current,
      fastMode: fast.currentValue === 'true',
      confirmed: [...(menu.current.confirmed ?? []), 'fastMode']
    }
  }
}

/** The chat server's id for a model value, so one write sets a `#variant` model and its effort. */
export function acpChatModel(
  dialect: Pick<AcpDialect, 'chatModelIds' | 'chatModelSplitsVariant'>,
  value: string,
  modelOption: SelectOption | null
): string {
  const model = dialect.chatModelIds?.get(value) ?? value
  const hash = dialect.chatModelSplitsVariant ? model.indexOf('#') : -1
  // A listed id that contains `#` is that model, not a selector.
  if (hash <= 0 || (modelOption && acpSelectChoices(modelOption).some((c) => c.value === model))) {
    return model
  }
  return `${model.slice(0, hash)}/${model.slice(hash + 1)}`
}

export type AcpOptionWrite =
  | { method: 'config'; configId: string; value: string }
  | { method: 'model'; modelId: string }

function selectByCategory(
  options: readonly SessionConfigOption[],
  category: string
): SelectOption | null {
  const option = options.find(
    (entry) => entry.category === category || (category === 'model' && entry.id === 'model')
  )
  return option?.type === 'select' ? option : null
}

export function resolveAcpOptionWrite(
  dialect: AcpDialect,
  configOptions: readonly SessionConfigOption[],
  models: SessionModelState | null,
  key: string,
  value: string
): AcpOptionWrite | null {
  if (key === 'fastMode' || key === 'thinking') {
    const id = key === 'fastMode' ? dialect.fastConfigId : dialect.thinkingConfigId
    const option = id ? configOptions.find((entry) => entry.id === id) : undefined
    return option?.type === 'select' ? { method: 'config', configId: option.id, value } : null
  }
  if (key === 'model') {
    const option = selectByCategory(configOptions, 'model')
    const model = acpChatModel(dialect, value, option)
    return option
      ? { method: 'config', configId: option.id, value: model }
      : models
        ? { method: 'model', modelId: model }
        : null
  }
  if (key === 'effort') {
    const option = acpEffortOption(configOptions)
    return option ? { method: 'config', configId: option.id, value } : null
  }
  if (key === 'interactionMode') {
    const option = selectByCategory(configOptions, 'mode')
    const native = acpInteractionModeValue(dialect.interactionModes, option, value)
    return option && native ? { method: 'config', configId: option.id, value: native } : null
  }
  return null
}

/** Concrete model id this session runs, resolving a family+effort config pair against `availableModels`. */
export function acpConcreteModelId(
  model: string | undefined,
  effort: string | undefined,
  state: SessionModelState | null
): string | undefined {
  if (!model) {
    return undefined
  }
  const available = state?.availableModels
  if (!available || available.length === 0) {
    return model
  }
  const hasBase = available.some((entry) => entry.modelId === model)
  if (effort) {
    const colonVariant = `${model}:${effort}`
    if (available.some((entry) => entry.modelId === colonVariant)) {
      return colonVariant
    }
    if (!hasBase) {
      const hyphenVariant = `${model}-${effort}`
      if (available.some((entry) => entry.modelId === hyphenVariant)) {
        return hyphenVariant
      }
    }
  }
  return model
}

export function buildAcpOptionsMenu(input: {
  dialect: Pick<AcpDialect, 'modelEfforts' | 'familyEfforts'>
  modelOption: SelectOption | null
  effortOption: SelectOption | null
  fastOption: SelectOption | null
  state: SessionModelState | null
  currentModel: string | undefined
  forkSupport: AgentSessionOptionsResult['forkSupport']
}): Pick<AgentSessionOptionsResult, 'models' | 'current' | 'forkSupport' | 'fastModeSupport'> {
  const { dialect, modelOption, effortOption, fastOption, state, currentModel, forkSupport } = input
  const models = acpModelMenuModels({ dialect, modelOption, effortOption, state, currentModel })
  const confirmed = [...(currentModel ? ['model'] : []), ...(effortOption ? ['effort'] : [])]
  return withFastModeOption(
    {
      models,
      forkSupport,
      current: {
        ...(currentModel ? { model: currentModel } : {}),
        ...(effortOption ? { effort: effortOption.currentValue } : {}),
        confirmed
      }
    },
    fastOption
  )
}
