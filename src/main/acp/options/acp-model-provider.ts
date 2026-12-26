import type { AgentSessionOptionsResult } from '../../../shared/agent-session/options/protocol/agent-session-options-result'
import { AgentSessionOptionRejectedError } from '../../native-chat/agent-session-wire/options/structured-agent-session-option-error'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import type { AcpOptionWrite } from './acp-option-write-resolution'
import { acpSelectByCategory, acpSelectById, acpSelectChoices } from './acp-select-choices'

type ProviderDialect = Pick<AcpDialect, 'modelProviderConfigId'>

export function acpModelProviderSelect(
  dialect: ProviderDialect,
  options: readonly SessionConfigOption[]
) {
  return acpSelectById(options, dialect.modelProviderConfigId)
}

export function acpModelProviderChanged(
  dialect: ProviderDialect,
  previous: readonly SessionConfigOption[],
  next: readonly SessionConfigOption[]
): boolean {
  const provider = acpModelProviderSelect(dialect, next)
  return (
    provider !== null &&
    provider.currentValue !== acpModelProviderSelect(dialect, previous)?.currentValue
  )
}

export function acpModelProviderMenu(
  dialect: ProviderDialect,
  config: readonly SessionConfigOption[]
): AgentSessionOptionsResult['modelProvider'] {
  const provider = acpModelProviderSelect(dialect, config)
  if (!provider) {
    return undefined
  }
  return {
    current: provider.currentValue,
    choices: acpSelectChoices(provider).map(({ value, name, description }) => ({
      value,
      label: name,
      ...(description ? { description } : {})
    }))
  }
}

export function resolveAcpModelProviderWrite(
  dialect: ProviderDialect,
  config: readonly SessionConfigOption[],
  value: string
): AcpOptionWrite | null {
  const provider = acpModelProviderSelect(dialect, config)
  return provider && value && acpSelectChoices(provider).some((choice) => choice.value === value)
    ? { method: 'config', configId: provider.id, value }
    : null
}

export function confirmAcpModelProviderWrite(
  config: readonly SessionConfigOption[],
  id: string,
  value: string
): void {
  if (
    acpSelectById(config, id)?.currentValue !== value ||
    !acpSelectByCategory(config, 'model')?.currentValue
  ) {
    throw new AgentSessionOptionRejectedError('Goose did not confirm the provider and model.')
  }
}
