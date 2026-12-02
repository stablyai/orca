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
import { acpCatalogModelWindow, acpProtocolModelWindow } from './acp-model-window'
import type { AcpModelWindowCatalog } from './acp-model-window'

type SelectOption = Extract<SessionConfigOption, { type: 'select' }>

/** Native choices never establish an unobserved model's capability or configured default. */
export function acpModelMenuModels(input: {
  dialect: Pick<AcpDialect, 'modelEfforts' | 'familyEfforts' | 'modelVariantFamilies'>
  modelOption: SelectOption | null
  effortOption: SelectOption | null
  state: SessionModelState | null
  currentModel: string | undefined
  /** The agent's own catalog of model windows; absent when the agent states none. */
  modelWindows?: AcpModelWindowCatalog
}): AgentSessionModelOption[] {
  const { dialect, modelOption, effortOption, state, currentModel, modelWindows } = input
  const sessionEfforts: AgentSessionOptionChoice[] = effortOption
    ? acpSelectChoices(effortOption).map((choice) => ({
        value: choice.value,
        label: choice.name,
        ...(choice.description ? { description: choice.description } : {})
      }))
    : []
  const rawModels = acpListedModels(modelOption, state)
  const listed = dialect.modelVariantFamilies
    ? dialect.modelVariantFamilies.collapseChoices(rawModels)
    : rawModels
  return listed.map((model) => {
    const info = state?.availableModels.find((entry) => entry.modelId === model.id)
    const variantEfforts = dialect.modelVariantFamilies?.efforts(model.id, rawModels)
    // The running model's live menu outranks variants advertised for its family.
    const advertised =
      (info ? dialect.modelEfforts?.(info) : undefined) ??
      (model.id === currentModel && sessionEfforts.length > 0
        ? undefined
        : (variantEfforts ??
          (model.id === currentModel
            ? undefined
            : dialect.familyEfforts?.(model.id, state?.availableModels ?? []))))
    // A current-session menu supplies no negative evidence about an unobserved model.
    const sessionMenu =
      model.id === currentModel
        ? { efforts: sessionEfforts }
        : (modelOption || effortOption) && !advertised
          ? { efforts: [], effortsKnown: false as const }
          : { efforts: [] }
    // The agent's own protocol metadata outranks its catalog; neither states a window as a guess.
    const contextWindowTokens =
      acpProtocolModelWindow(info) ?? acpCatalogModelWindow(modelWindows, model.id)
    return {
      ...model,
      isDefault: false,
      ...(contextWindowTokens ? { contextWindowTokens } : {}),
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
    const rawModels = acpListedModels(option, models)
    const rawCurrent = (option?.currentValue ?? models?.currentModelId) || undefined
    const resolved =
      dialect.modelVariantFamilies?.resolveModelId(value, undefined, rawModels, rawCurrent) ?? null
    const model = resolved ?? acpChatModel(dialect, value, option)
    return option
      ? { method: 'config', configId: option.id, value: model }
      : models
        ? { method: 'model', modelId: model }
        : null
  }
  if (key === 'effort') {
    const option = acpEffortOption(configOptions)
    if (option) {
      return { method: 'config', configId: option.id, value }
    }
    const modelOption = selectByCategory(configOptions, 'model')
    const rawModels = acpListedModels(modelOption, models)
    const rawCurrent = (modelOption?.currentValue ?? models?.currentModelId) || undefined
    const currentFamily =
      rawCurrent &&
      (dialect.modelVariantFamilies?.splitCurrent(rawCurrent, rawModels)?.model ?? rawCurrent)
    const variant =
      currentFamily &&
      dialect.modelVariantFamilies?.resolveModelId(currentFamily, value, rawModels, rawCurrent)
    if (!variant) {
      return null
    }
    return modelOption
      ? { method: 'config', configId: modelOption.id, value: variant }
      : models
        ? { method: 'model', modelId: variant }
        : null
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
  state: SessionModelState | null,
  dialect?: Pick<AcpDialect, 'modelVariantFamilies'>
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
    if (dialect?.modelVariantFamilies && available.some((e) => e.modelId === colonVariant)) {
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

function idSelect(
  options: readonly SessionConfigOption[],
  id: string | undefined
): SelectOption | null {
  const option = id ? options.find((entry) => entry.id === id) : undefined
  return option?.type === 'select' ? option : null
}

export function acpCurrentModelAndEffort(
  dialect: Pick<AcpDialect, 'invalidOptionValue' | 'modelVariantFamilies'>,
  configOptions: readonly SessionConfigOption[],
  state: SessionModelState | null
): { model: string | undefined; effort: string | undefined } {
  const modelOption = selectByCategory(configOptions, 'model')
  const effortOption = acpEffortOption(configOptions)
  const raw = (modelOption?.currentValue ?? state?.currentModelId) || undefined
  const valid = raw && !dialect.invalidOptionValue?.('model', raw) ? raw : undefined
  const split =
    valid && dialect.modelVariantFamilies
      ? dialect.modelVariantFamilies.splitCurrent(valid, acpListedModels(modelOption, state))
      : null
  return {
    model: split?.model ?? valid,
    effort: effortOption?.currentValue ?? split?.effort
  }
}

export function acpVariantModelEfforts(
  dialect: Pick<AcpDialect, 'invalidOptionValue' | 'modelVariantFamilies'>,
  configOptions: readonly SessionConfigOption[],
  state: SessionModelState | null
) {
  if (!dialect.modelVariantFamilies) {
    return undefined
  }
  const modelOption = selectByCategory(configOptions, 'model')
  const { model } = acpCurrentModelAndEffort(dialect, configOptions, state)
  return model
    ? dialect.modelVariantFamilies.efforts(model, acpListedModels(modelOption, state))
    : undefined
}

export function acpEffortAvailability(
  dialect: Pick<AcpDialect, 'clampsUnlistedEffort' | 'invalidOptionValue' | 'modelVariantFamilies'>,
  configOptions: readonly SessionConfigOption[],
  state: SessionModelState | null,
  value: string
): { offers: boolean; refuses: boolean } {
  const effortOption = acpEffortOption(configOptions)
  if (effortOption) {
    const offers = Boolean(
      dialect.clampsUnlistedEffort ||
      acpSelectChoices(effortOption).some((choice) => choice.value === value)
    )
    return { offers, refuses: !offers }
  }
  const variant = acpVariantModelEfforts(dialect, configOptions, state)
  if (!variant) {
    return { offers: false, refuses: false }
  }
  const offers = variant.efforts.some((choice) => choice.value === value)
  return { offers, refuses: !offers }
}

export function buildAcpOptionsMenu(
  dialect: Pick<
    AcpDialect,
    | 'modelEfforts'
    | 'familyEfforts'
    | 'modelVariantFamilies'
    | 'invalidOptionValue'
    | 'fastConfigId'
  >,
  configOptions: readonly SessionConfigOption[],
  state: SessionModelState | null,
  /** The agent's own catalog of model windows; absent when the agent states none. */
  modelWindows: AcpModelWindowCatalog | undefined,
  forkSupport: AgentSessionOptionsResult['forkSupport']
): Pick<AgentSessionOptionsResult, 'models' | 'current' | 'forkSupport' | 'fastModeSupport'> {
  const modelOption = selectByCategory(configOptions, 'model')
  const effortOption = acpEffortOption(configOptions)
  const current = acpCurrentModelAndEffort(dialect, configOptions, state)
  const models = acpModelMenuModels({
    dialect,
    modelOption,
    effortOption,
    state,
    currentModel: current.model,
    modelWindows
  })
  const confirmed = [
    ...(current.model ? ['model'] : []),
    ...(current.effort !== undefined ? ['effort'] : [])
  ]
  return withFastModeOption(
    {
      models,
      forkSupport,
      current: {
        ...(current.model ? { model: current.model } : {}),
        ...(current.effort !== undefined ? { effort: current.effort } : {}),
        confirmed
      }
    },
    idSelect(configOptions, dialect.fastConfigId)
  )
}
