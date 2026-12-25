import {
  acpEffortOption,
  acpInteractionModeValue,
  acpListedModels,
  acpSelectByCategory,
  acpSelectChoices
} from './acp-select-choices'
import { groupedFamilySelector } from './acp-grouped-selector'
export {
  acpConcreteModelId,
  acpGroupedSelection,
  groupedFamilySelector,
  groupedSelectorVariants
} from './acp-grouped-selector'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { SessionConfigOption, SessionModelState } from '../generated/acp-protocol.generated'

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
    const families = dialect.modelVariantFamilies
    const resolved =
      families?.resolveModelId(value, undefined, rawModels, rawCurrent) ??
      (families && option && models && !rawModels.some(({ id }) => id === value)
        ? groupedFamilySelector(families, value, option, models)
        : null)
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
