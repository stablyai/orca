import { acpSelectByCategory, acpSelectChoices } from './acp-select-choices'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'

export function resolveAcpConfigOptionWrite(
  dialect: Pick<AcpDialect, 'fastConfigId' | 'thinkingConfigId'>,
  configOptions: readonly SessionConfigOption[],
  key: 'fastMode' | 'thinking' | 'contextWindow',
  value: string
): { method: 'config'; configId: string; value: string } | null {
  if (key === 'contextWindow') {
    const option = acpSelectByCategory(configOptions, 'context_window')
    if (!option || !acpSelectChoices(option).some((choice) => choice.value === value)) {
      return null
    }
    return { method: 'config', configId: option.id, value }
  }
  const id = key === 'fastMode' ? dialect.fastConfigId : dialect.thinkingConfigId
  const option = id ? configOptions.find((entry) => entry.id === id) : undefined
  return option?.type === 'select' ? { method: 'config', configId: option.id, value } : null
}
