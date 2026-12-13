import {
  acpEffortOption,
  acpListedModels,
  acpSelectByCategory,
  acpSelectChoices
} from './acp-select-choices'
export {
  acpChatModel,
  acpConcreteModelId,
  resolveAcpOptionWrite,
  type AcpOptionWrite
} from './acp-option-write-resolution'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { AgentSessionOptionChoice } from '../../../shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AgentSessionOptionsResult } from '../../../shared/agent-session/options/protocol/agent-session-options-result'
import type {
  ModelInfo,
  SessionConfigOption,
  SessionModelState
} from '../generated/acp-protocol.generated'

type SelectOption = Extract<SessionConfigOption, { type: 'select' }>

/** Native choices never establish an unobserved model's capability or configured default. */
export function acpModelMenuModels(input: {
  dialect: Pick<
    AcpDialect,
    | 'modelEfforts'
    | 'familyEfforts'
    | 'modelVariantFamilies'
    | 'wireEffortValue'
    | 'modelStateControls'
  >
  modelOption: SelectOption | null
  effortOption: SelectOption | null
  state: SessionModelState | null
  currentModel: string | undefined
}): AgentSessionModelOption[] {
  const { dialect, modelOption, effortOption, state, currentModel } = input
  const sessionEfforts: AgentSessionOptionChoice[] = effortOption
    ? acpSelectChoices(effortOption).map((choice) => ({
        value: toOrcaEffort(dialect, choice.value),
        label: choice.name,
        ...(choice.description ? { description: choice.description } : {})
      }))
    : []
  const rawModels = acpListedModels(modelOption, state)
  const listed = dialect.modelVariantFamilies
    ? dialect.modelVariantFamilies.collapseChoices(rawModels)
    : rawModels
  const availableModels = state?.availableModels ?? []
  const availableById = new Map<string, ModelInfo>()
  for (const entry of availableModels) {
    if (!availableById.has(entry.modelId)) {
      availableById.set(entry.modelId, entry)
    }
  }
  const variantEffortsByFamily = dialect.modelVariantFamilies?.effortsByFamily?.(rawModels)
  const familyEffortsById =
    availableModels.length > 0 ? dialect.familyEfforts?.(availableModels, modelOption) : undefined
  return listed.map((model) => {
    const info = availableById.get(model.id)
    const variantEfforts = variantEffortsByFamily
      ? variantEffortsByFamily.get(model.id)
      : dialect.modelVariantFamilies?.efforts(model.id, rawModels)
    // The running model's live menu outranks variants advertised for its family.
    const advertised =
      (info ? dialect.modelEfforts?.(info) : undefined) ??
      (model.id === currentModel && sessionEfforts.length > 0
        ? undefined
        : (variantEfforts ??
          (model.id === currentModel ? undefined : familyEffortsById?.get(model.id))))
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

function toOrcaEffort(dialect: Pick<AcpDialect, 'wireEffortValue'>, value: string): string {
  return dialect.wireEffortValue ? dialect.wireEffortValue.toOrca(value) : value
}

function idSelect(
  options: readonly SessionConfigOption[],
  id: string | undefined
): SelectOption | null {
  const option = id ? options.find((entry) => entry.id === id) : undefined
  return option?.type === 'select' ? option : null
}

export function acpCurrentModelAndEffort(
  dialect: Pick<
    AcpDialect,
    'invalidOptionValue' | 'modelVariantFamilies' | 'wireEffortValue' | 'modelStateControls'
  >,
  configOptions: readonly SessionConfigOption[],
  state: SessionModelState | null
): { model: string | undefined; effort: string | undefined } {
  const modelOption = dialect.modelStateControls
    ? null
    : acpSelectByCategory(configOptions, 'model')
  const effortOption = acpEffortOption(configOptions)
  const raw = (modelOption?.currentValue ?? state?.currentModelId) || undefined
  const valid = raw && !dialect.invalidOptionValue?.('model', raw) ? raw : undefined
  const split =
    valid && dialect.modelVariantFamilies
      ? dialect.modelVariantFamilies.splitCurrent(valid, acpListedModels(modelOption, state))
      : null
  const rawEffort = effortOption?.currentValue
  const effort =
    dialect.modelStateControls && split
      ? split.effort
      : rawEffort !== undefined
        ? toOrcaEffort(dialect, rawEffort)
        : split?.effort
  return {
    model: split?.model ?? valid,
    effort
  }
}

export function acpVariantModelEfforts(
  dialect: Pick<AcpDialect, 'invalidOptionValue' | 'modelVariantFamilies' | 'modelStateControls'>,
  configOptions: readonly SessionConfigOption[],
  state: SessionModelState | null
) {
  if (!dialect.modelVariantFamilies) {
    return undefined
  }
  const modelOption = dialect.modelStateControls
    ? null
    : acpSelectByCategory(configOptions, 'model')
  const { model } = acpCurrentModelAndEffort(dialect, configOptions, state)
  return model
    ? dialect.modelVariantFamilies.efforts(model, acpListedModels(modelOption, state))
    : undefined
}

export function acpEffortAvailability(
  dialect: Pick<
    AcpDialect,
    | 'clampsUnlistedEffort'
    | 'invalidOptionValue'
    | 'modelVariantFamilies'
    | 'wireEffortValue'
    | 'modelStateControls'
  >,
  configOptions: readonly SessionConfigOption[],
  state: SessionModelState | null,
  value: string
): { offers: boolean; refuses: boolean } {
  const effortOption = acpEffortOption(configOptions)
  const variant = acpVariantModelEfforts(dialect, configOptions, state)
  if (dialect.modelStateControls && variant) {
    const offers = variant.efforts.some((choice) => choice.value === value)
    return { offers, refuses: !offers }
  }
  if (effortOption) {
    const offers = Boolean(
      dialect.clampsUnlistedEffort ||
      acpSelectChoices(effortOption).some((choice) => toOrcaEffort(dialect, choice.value) === value)
    )
    return { offers, refuses: !offers }
  }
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
    | 'wireEffortValue'
    | 'modelStateControls'
    | 'interactionModeCategory'
    | 'interactionModes'
  >,
  configOptions: readonly SessionConfigOption[],
  state: SessionModelState | null,
  forkSupport: AgentSessionOptionsResult['forkSupport']
): Pick<AgentSessionOptionsResult, 'models' | 'current' | 'forkSupport' | 'fastModeSupport'> {
  const modelOption = dialect.modelStateControls
    ? null
    : acpSelectByCategory(configOptions, 'model')
  const effortOption =
    dialect.modelStateControls && acpVariantModelEfforts(dialect, configOptions, state)
      ? null
      : acpEffortOption(configOptions)
  const current = acpCurrentModelAndEffort(dialect, configOptions, state)
  const models = acpModelMenuModels({
    dialect,
    modelOption,
    effortOption,
    state,
    currentModel: current.model
  })
  const nativeMode = acpSelectByCategory(
    configOptions,
    dialect.interactionModeCategory ?? 'mode'
  )?.currentValue
  const interactionMode = (['default', 'plan'] as const).find(
    (mode) => nativeMode !== undefined && dialect.interactionModes?.[mode] === nativeMode
  )
  const confirmed = [
    ...(current.model ? ['model'] : []),
    ...(current.effort !== undefined ? ['effort'] : []),
    ...(interactionMode !== undefined ? ['interactionMode'] : [])
  ]
  return withFastModeOption(
    {
      models,
      forkSupport,
      current: {
        ...(current.model ? { model: current.model } : {}),
        ...(current.effort !== undefined ? { effort: current.effort } : {}),
        ...(interactionMode !== undefined ? { interactionMode } : {}),
        confirmed
      }
    },
    idSelect(configOptions, dialect.fastConfigId)
  )
}
