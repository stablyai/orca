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
export { acpGroupedSelection } from './acp-grouped-selection'
import { fillUnknownModelEfforts } from '#shared/agent-session/options/model-catalog/agent-session-model-efforts'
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
    'modelEfforts' | 'familyEfforts' | 'modelVariantFamilies' | 'wireEffortValue'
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
      (info ? dialect.modelEfforts?.(info, modelOption !== null) : undefined) ??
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
  dialect: Pick<AcpDialect, 'invalidOptionValue' | 'modelVariantFamilies' | 'wireEffortValue'>,
  configOptions: readonly SessionConfigOption[],
  state: SessionModelState | null
): { model: string | undefined; effort: string | undefined } {
  const modelOption = acpSelectByCategory(configOptions, 'model')
  const effortOption = acpEffortOption(configOptions)
  const raw = (modelOption?.currentValue ?? state?.currentModelId) || undefined
  const valid = raw && !dialect.invalidOptionValue?.('model', raw) ? raw : undefined
  const split =
    valid && dialect.modelVariantFamilies
      ? dialect.modelVariantFamilies.splitCurrent(valid, acpListedModels(modelOption, state))
      : null
  const rawEffort = effortOption?.currentValue
  const effort = rawEffort !== undefined ? toOrcaEffort(dialect, rawEffort) : split?.effort
  return {
    model: split?.model ?? valid,
    effort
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
  const modelOption = acpSelectByCategory(configOptions, 'model')
  const { model } = acpCurrentModelAndEffort(dialect, configOptions, state)
  return model
    ? dialect.modelVariantFamilies.efforts(model, acpListedModels(modelOption, state))
    : undefined
}

export function acpEffortAvailability(
  dialect: Pick<
    AcpDialect,
    'clampsUnlistedEffort' | 'invalidOptionValue' | 'modelVariantFamilies' | 'wireEffortValue'
  >,
  configOptions: readonly SessionConfigOption[],
  state: SessionModelState | null,
  value: string
): { offers: boolean; refuses: boolean } {
  const effortOption = acpEffortOption(configOptions)
  if (effortOption) {
    const offers = Boolean(
      dialect.clampsUnlistedEffort ||
      acpSelectChoices(effortOption).some((choice) => toOrcaEffort(dialect, choice.value) === value)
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

/** The session's menu with what a full listing adds: the other models, and their efforts. */
export function readAcpOptionsMenu(
  options: {
    dialect: AcpDialect
    configOptions: readonly SessionConfigOption[]
    fullModelList: readonly AgentSessionModelOption[] | null
  },
  state: SessionModelState | null,
  forkSupport: AgentSessionOptionsResult['forkSupport']
): ReturnType<typeof buildAcpOptionsMenu> {
  const { dialect, configOptions, fullModelList } = options
  const menu = buildAcpOptionsMenu(dialect, configOptions, state, forkSupport)
  if (!fullModelList) {
    return { ...menu, models: markAgentDefaults(dialect, configOptions, menu.models) }
  }
  const models = markAgentDefaults(
    dialect,
    configOptions,
    fillUnknownModelEfforts(menu.models, fullModelList)
  )
  if (dialect.modelValues?.partial(configOptions)) {
    const reported = new Set(models.map(({ id }) => id))
    models.push(...fullModelList.filter(({ id }) => !reported.has(id)))
  }
  return { ...menu, models }
}

/** The menu's own rows; a listing marks the ones it adds. */
function markAgentDefaults(
  dialect: Pick<AcpDialect, 'modelValues'>,
  configOptions: readonly SessionConfigOption[],
  models: AgentSessionModelOption[]
): AgentSessionModelOption[] {
  const option = acpSelectByCategory(configOptions, 'model')
  const { modelValues } = dialect
  return option && modelValues
    ? models.map((row) =>
        modelValues.savesDefault(row.id, option) ? { ...row, savesAgentDefault: true } : row
      )
    : models
}

/** False while the session's menu leaves out models a listing has yet to add. */
export function listsEveryAcpModel(options: Parameters<typeof readAcpOptionsMenu>[0]): boolean {
  return (
    options.fullModelList !== null || !options.dialect.modelValues?.partial(options.configOptions)
  )
}

export function acpOrcaConfigOptions(
  dialect: Pick<AcpDialect, 'modelValues'>,
  options: SessionConfigOption[]
): SessionConfigOption[] {
  return dialect.modelValues?.toOrca(options) ?? options
}

/** A config write as the agent's present menu spells it. */
export function acpWireValue(
  {
    dialect,
    configOptions
  }: Pick<Parameters<typeof readAcpOptionsMenu>[0], 'dialect' | 'configOptions'>,
  { configId, value }: { configId: string; value: string }
): string {
  const option = acpSelectByCategory(configOptions, 'model')
  return option?.id === configId ? (dialect.modelValues?.toWire(value, option) ?? value) : value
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
  >,
  configOptions: readonly SessionConfigOption[],
  state: SessionModelState | null,
  forkSupport: AgentSessionOptionsResult['forkSupport']
): Pick<AgentSessionOptionsResult, 'models' | 'current' | 'forkSupport' | 'fastModeSupport'> {
  const modelOption = acpSelectByCategory(configOptions, 'model')
  const effortOption = acpEffortOption(configOptions)
  const current = acpCurrentModelAndEffort(dialect, configOptions, state)
  const models = acpModelMenuModels({
    dialect,
    modelOption,
    effortOption,
    state,
    currentModel: current.model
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
