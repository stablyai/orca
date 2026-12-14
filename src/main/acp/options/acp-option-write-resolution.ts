import {
  acpEffortOption,
  acpInteractionModeValue,
  acpListedModels,
  acpSelectByCategory,
  acpSelectChoices
} from './acp-select-choices'
import type { AcpDialect, AcpModelVariantFamilies } from '../acp-dialects/acp-dialect'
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
    const option = dialect.modelStateControls ? null : acpSelectByCategory(configOptions, 'model')
    const rawModels = acpListedModels(option, models)
    const rawCurrent = (option?.currentValue ?? models?.currentModelId) || undefined
    const families = dialect.modelVariantFamilies
    const resolved =
      families?.resolveModelId(value, undefined, rawModels, rawCurrent) ??
      (families && option && models && !rawModels.some(({ id }) => id === value)
        ? groupedFamilySelector(families, value, option, models)
        : null)
    if (dialect.modelStateControls && !resolved && !rawModels.some((row) => row.id === value)) {
      return null
    }
    const model = resolved ?? acpChatModel(dialect, value, option)
    return option
      ? { method: 'config', configId: option.id, value: model }
      : models
        ? { method: 'model', modelId: model }
        : null
  }
  if (key === 'effort') {
    if (dialect.modelStateControls && models) {
      const rawModels = acpListedModels(null, models)
      const families = dialect.modelVariantFamilies
      const current = models.currentModelId
      const family = families?.splitCurrent(current, rawModels)?.model ?? current
      const variant = families?.resolveModelId(family, value, rawModels, current)
      if (variant) {
        return { method: 'model', modelId: variant }
      }
      if (families?.efforts(family, rawModels)) {
        return null
      }
    }
    const option = acpEffortOption(configOptions)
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
    const option = acpSelectByCategory(configOptions, dialect.interactionModeCategory ?? 'mode')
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

type VariantId = { family: string; separator: string; suffix: string }
type GroupEntry = { info: ModelInfo; isVariant: boolean }

function splitVariantId(modelId: string, colonOnly: boolean): VariantId | null {
  const colon = modelId.lastIndexOf(':')
  const at = colonOnly ? colon : Math.max(colon, modelId.lastIndexOf('-'))
  const suffix = modelId.slice(at + 1)
  if (at <= 0 || suffix.length === 0 || suffix.includes('/')) {
    return null
  }
  return { family: modelId.slice(0, at), separator: modelId[at], suffix }
}

/** A grouped selector's variants by level. */
type GroupedSelectorVariants = ReadonlyMap<string, ModelInfo>

// A variant whose id is the family itself splits into a shorter prefix, so the longest wins.
function groupVariants(
  entries: readonly GroupEntry[],
  colonOnly: boolean
): GroupedSelectorVariants | undefined {
  const splits = entries.map((entry) => ({
    ...entry,
    split: splitVariantId(entry.info.modelId, colonOnly)
  }))
  let family: VariantId | undefined
  for (const { split, isVariant } of splits) {
    if (isVariant && split && (!family || split.family.length > family.family.length)) {
      family = split
    }
  }
  if (!family) {
    return undefined
  }
  const variants = new Map<string, ModelInfo>()
  for (const { info, split, isVariant } of splits) {
    if (info.modelId === family.family) {
      continue
    }
    if (split?.family !== family.family || split.separator !== family.separator) {
      return undefined
    }
    if (isVariant) {
      variants.set(split.suffix, info)
    }
  }
  return variants
}

/** agy lists a family's `:<level>` / `-<level>` variants, named `<group> (<Level>)`, under one
 *  model select choice named `<group>`. Maps each of `values` whose name no other choice shares to
 *  its variants, when they and any entry named `<group>` are all one family under one separator.
 *  A `:` level may contain `-` (`c/g:extra-high`). */
export function groupedSelectorVariants(
  values: ReadonlySet<string>,
  choices: readonly SessionConfigSelectOption[],
  available: readonly ModelInfo[]
): Map<string, GroupedSelectorVariants> {
  // null once two choices share a name.
  const valueByName = new Map<string, string | null>()
  const groupByValue = new Map<string, string>()
  for (const { value, name } of choices) {
    const seen = valueByName.get(name)
    valueByName.set(name, seen === undefined || seen === value ? value : null)
    if (values.has(value) && !groupByValue.has(value)) {
      groupByValue.set(value, name)
    }
  }
  const result = new Map<string, GroupedSelectorVariants>()
  const groups = new Set(
    [...groupByValue.values()].filter((name) => name !== '' && valueByName.get(name) !== null)
  )
  if (groups.size === 0) {
    return result
  }
  const entriesByGroup = new Map<string, GroupEntry[]>()
  const add = (group: string, info: ModelInfo, isVariant: boolean) => {
    const entries = entriesByGroup.get(group)
    if (entries) {
      entries.push({ info, isVariant })
    } else {
      entriesByGroup.set(group, [{ info, isVariant }])
    }
  }
  for (const info of available) {
    if (groups.has(info.name)) {
      add(info.name, info, false)
    }
    const group = stripVariantEffortLabel(info.name)
    if (group !== null && groups.has(group)) {
      add(group, info, true)
    }
  }
  for (const [value, group] of groupByValue) {
    const entries = entriesByGroup.get(group)
    const variants = entries && (groupVariants(entries, false) ?? groupVariants(entries, true))
    if (variants) {
      result.set(value, variants)
    }
  }
  return result
}

function groupedFamilySelector(
  families: AcpModelVariantFamilies,
  family: string,
  option: SelectOption,
  models: SessionModelState
): string | null {
  const efforts = families.efforts(family, acpListedModels(null, models))?.efforts
  if (!efforts?.length) {
    return null
  }
  const choices = acpSelectChoices(option)
  const values = new Set(choices.map(({ value }) => value))
  let match: string | null = null
  for (const [selector, variants] of groupedSelectorVariants(
    values,
    choices,
    models.availableModels
  )) {
    // The next option write applies effort, so the selector has to cover the whole family.
    if (efforts.every(({ value }) => variants.get(value)?.modelId === `${family}:${value}`)) {
      if (match !== null) {
        return null
      }
      match = selector
    }
  }
  return match
}

/** Concrete model id this session runs, resolving a family+effort pair against offered models. */
export function acpConcreteModelId(
  model: string | undefined,
  effort: string | undefined,
  state: SessionModelState | null,
  dialect?: Pick<AcpDialect, 'modelVariantFamilies' | 'modelStateControls'>,
  configOptions?: readonly SessionConfigOption[]
): string | undefined {
  if (!model || !effort) {
    return model
  }
  if (dialect?.modelStateControls && state) {
    return (
      dialect.modelVariantFamilies?.resolveModelId(
        model,
        effort,
        acpListedModels(null, state),
        state.currentModelId
      ) ?? model
    )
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
      const resolved = groupedSelectorVariants(new Set([model]), choices, available!)
        .get(model)
        ?.get(effort)
      if (resolved) {
        return resolved.modelId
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
