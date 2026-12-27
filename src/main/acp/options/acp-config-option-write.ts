import { acpListedModels, acpSelectByCategory, acpSelectChoices } from './acp-select-choices'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type {
  ModelInfo,
  SessionConfigOption,
  SessionModelState
} from '../generated/acp-protocol.generated'

export function resolveAcpConfigOptionWrite(
  dialect: Pick<
    AcpDialect,
    'fastConfigId' | 'thinkingConfigId' | 'contextWindowCommand' | 'modelEfforts'
  >,
  configOptions: readonly SessionConfigOption[],
  key: 'fastMode' | 'thinking' | 'contextWindow',
  value: string,
  models?: SessionModelState | null
):
  | { method: 'config'; configId: string; value: string }
  | { method: 'contextWindowCommand'; value: string }
  | null {
  if (key === 'contextWindow') {
    const option = acpSelectByCategory(configOptions, 'context_window')
    if (option && acpSelectChoices(option).some((choice) => choice.value === value)) {
      return { method: 'config', configId: option.id, value }
    }
    if (!dialect.contextWindowCommand) {
      return null
    }
    const numeric = Number(value)
    if (!Number.isSafeInteger(numeric) || numeric <= 0) {
      return null
    }
    const modelOption = acpSelectByCategory(configOptions, 'model')
    const listed = acpListedModels(modelOption, models ?? null)
    const currentModelId = models?.currentModelId ?? modelOption?.currentValue
    const current = listed.find((model) => model.id === currentModelId)
    const advertised = current
      ? dialect.modelEfforts?.(
          { modelId: current.id, name: current.label, _meta: current._meta } as ModelInfo,
          true
        )
      : undefined
    if (
      advertised?.contextWindows &&
      !advertised.contextWindows.some((choice) => choice.value === value)
    ) {
      return null
    }
    return { method: 'contextWindowCommand', value }
  }
  const id = key === 'fastMode' ? dialect.fastConfigId : dialect.thinkingConfigId
  const option = id ? configOptions.find((entry) => entry.id === id) : undefined
  return option?.type === 'select' ? { method: 'config', configId: option.id, value } : null
}
