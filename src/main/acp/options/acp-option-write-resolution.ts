import {
  acpEffortOption,
  acpInteractionModeValue,
  acpListedModels,
  acpSelectByCategory,
  acpSelectChoices
} from './acp-select-choices'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { SessionConfigOption, SessionModelState } from '../generated/acp-protocol.generated'
import { acpThinkingVariantEffortWrite, type AcpOptionWrite } from './acp-option-write'
export type { AcpOptionWrite }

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
    const modelOption = acpSelectByCategory(configOptions, 'model')
    const thinkingVariant = acpThinkingVariantEffortWrite(dialect, modelOption, key, value)
    if (thinkingVariant) {
      return thinkingVariant
    }
    const option = acpEffortOption(configOptions)
    if (option) {
      const wireValue = dialect.wireEffortValue ? dialect.wireEffortValue.toWire(value) : value
      return { method: 'config', configId: option.id, value: wireValue }
    }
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
  const configIds = modelOption ? acpSelectChoices(modelOption).map((choice) => choice.value) : []
  if (!hasAvailable && configIds.length === 0) {
    return model
  }
  const colonVariant = `${model}:${effort}`
  if (
    dialect?.modelVariantFamilies &&
    ((hasAvailable && available!.some((entry) => entry.modelId === colonVariant)) ||
      configIds.includes(colonVariant))
  ) {
    return colonVariant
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
