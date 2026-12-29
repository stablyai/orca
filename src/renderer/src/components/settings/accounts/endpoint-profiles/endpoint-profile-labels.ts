import { useTranslate } from '@/i18n/use-translate'
import type {
  EndpointProfileAgent,
  EndpointProfileProtocol
} from '../../../../../../shared/endpoint-profiles/endpoint-profile-types'

export function useEndpointProfileProtocolLabel(): (protocol: EndpointProfileProtocol) => string {
  const t = useTranslate()
  return (protocol) =>
    protocol === 'anthropic'
      ? t('accounts.endpointProfiles.protocolAnthropic', 'Anthropic-compatible')
      : t('accounts.endpointProfiles.protocolOpenai', 'OpenAI-compatible')
}

export function useEndpointProfileAgentLabel(): (agent: EndpointProfileAgent) => string {
  const t = useTranslate()
  return (agent) => {
    switch (agent) {
      case 'claude':
        return t('accounts.endpointProfiles.agentClaude', 'Claude Code')
      case 'qwen-code':
        return t('accounts.endpointProfiles.agentQwenCode', 'Qwen Code')
      case 'pi':
        return t('accounts.endpointProfiles.agentPi', 'Pi')
    }
  }
}
