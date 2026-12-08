import {
  acpEffortOption,
  acpInteractionModeValue,
  acpListedModels,
  acpSelectByCategory,
  acpSelectChoices
} from './acp-select-choices'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type {
  ModelInfo,
  SessionConfigOption,
  SessionConfigSelectOption,
  SessionModelState
} from '../generated/acp-protocol.generated'

type SelectOption = Extract<SessionConfigOption, { type: 'select' }>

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
    const option = acpSelectByCategory(configOptions, 'model')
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
    const option = acpEffortOption(configOptions, dialect.effortConfigId)
    if (option) {
      const wireValue = dialect.wireEffortValue ? dialect.wireEffortValue.toWire(value) : value
      return { method: 'config', configId: option.id, value: wireValue }
    }
    const modelOption = acpSelectByCategory(configOptions, 'model')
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
    const option = acpSelectByCategory(configOptions, 'mode')
    const native = acpInteractionModeValue(dialect.interactionModes, option, value)
    return option && native ? { method: 'config', configId: option.id, value: native } : null
  }
  return null
}

function stripVariantEffortLabel(name: string): string | null {
  if (!name.endsWith(')')) {
    return null
  }
  const open = name.lastIndexOf('(')
  if (
    open <= 0 ||
    open === name.length - 2 ||
    name[open - 1] !== ' ' ||
    name.indexOf(')', open) !== name.length - 1
  ) {
    return null
  }
  return name.slice(0, open).trimEnd()
}

function isSameVariantFamily(modelId: string, family: string, separator: ':' | '-'): boolean {
  if (modelId === family) {
    return true
  }
  if (!modelId.startsWith(family) || modelId[family.length] !== separator) {
    return false
  }
  const level = modelId.slice(family.length + 1)
  return level.length > 0 && !level.includes('/') && !level.includes(separator)
}

// agy groups `:<level>` / `-<level>` variants named `<selector name> (<Level>)` under one selector.
function resolveGroupedVariantModel(
  model: string,
  effort: string,
  available: readonly ModelInfo[],
  choices: readonly SessionConfigSelectOption[]
): string | undefined {
  const group = choices.find((choice) => choice.value === model)?.name
  if (!group || choices.some((choice) => choice.value !== model && choice.name === group)) {
    return undefined
  }
  const groupEntries: ModelInfo[] = []
  let match: ModelInfo | undefined
  const colonSuffix = `:${effort}`
  const hyphenSuffix = `-${effort}`
  for (const entry of available) {
    const stripped = stripVariantEffortLabel(entry.name)
    if (stripped !== group && entry.name !== group) {
      continue
    }
    groupEntries.push(entry)
    if (
      stripped === group &&
      entry.modelId.length > effort.length + 1 &&
      (entry.modelId.endsWith(colonSuffix) || entry.modelId.endsWith(hyphenSuffix))
    ) {
      if (match && match.modelId !== entry.modelId) {
        return undefined
      }
      match = entry
    }
  }
  if (!match) {
    return undefined
  }
  const family = match.modelId.slice(0, -(effort.length + 1))
  const separator = match.modelId[family.length] === ':' ? ':' : '-'
  return groupEntries.every((entry) => isSameVariantFamily(entry.modelId, family, separator))
    ? match.modelId
    : undefined
}

/** Concrete model id this session runs, resolving a family+effort pair against offered models. */
export function acpConcreteModelId(
  model: string | undefined,
  effort: string | undefined,
  state: SessionModelState | null,
  dialect?: Pick<AcpDialect, 'modelVariantFamilies'>,
  configOptions?: readonly SessionConfigOption[]
): string | undefined {
  if (!model || !effort) {
    return model
  }
  const available = state?.availableModels
  const hasAvailable = Boolean(available && available.length > 0)
  const modelOption = configOptions ? acpSelectByCategory(configOptions, 'model') : null
  const choices = modelOption ? acpSelectChoices(modelOption) : []
  const configIds = choices.map((choice) => choice.value)
  if (!hasAvailable && configIds.length === 0) {
    return model
  }
  if (dialect?.modelVariantFamilies) {
    const colonVariant = `${model}:${effort}`
    if (
      (hasAvailable && available!.some((entry) => entry.modelId === colonVariant)) ||
      configIds.includes(colonVariant)
    ) {
      return colonVariant
    }
    if (model.includes(':')) {
      const pool = hasAvailable
        ? available!.map((entry) => ({ id: entry.modelId, label: entry.name }))
        : choices.map((choice) => ({ id: choice.value, label: choice.name }))
      const split = dialect.modelVariantFamilies.splitCurrent(model, pool)
      if (split && split.effort !== effort) {
        return undefined
      }
    }
    if (hasAvailable && !available!.some((entry) => entry.modelId === model)) {
      const resolved = resolveGroupedVariantModel(model, effort, available!, choices)
      if (resolved) {
        return resolved
      }
    }
  }
  // Keep legacy `availableModels` authoritative for hyphen variants when both are present.
  const hyphenPool = hasAvailable ? available!.map((entry) => entry.modelId) : configIds
  if (!hyphenPool.includes(model)) {
    const hyphenVariant = `${model}-${effort}`
    if (hyphenPool.includes(hyphenVariant)) {
      return hyphenVariant
    }
  }
  return model
}
