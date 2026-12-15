import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { AntigravityChatAuthConfig } from '../../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { SelectItem } from '../ui/select'

const GOOGLE_METHODS: readonly AntigravityChatAuthConfig['method'][] = [
  'oauth-personal',
  'oauth-business'
]
const ALL_METHODS: readonly AntigravityChatAuthConfig['method'][] = [
  ...GOOGLE_METHODS,
  'gemini-api-key',
  'agent-platform'
]

export function antigravityChatAuthMethodLabel(
  method: string,
  t: Translate = translate,
  options?: { gateway?: boolean }
): string | null {
  switch (method) {
    case 'oauth-personal':
      return options?.gateway
        ? t('accounts.antigravity.gateway', 'Configured gateway')
        : t('accounts.antigravity.personal', 'Google account')
    case 'oauth-business':
      return t('accounts.antigravity.enterprise', 'Gemini Enterprise')
    case 'gemini-api-key':
      return t('accounts.antigravity.apiKey', 'Gemini API key')
    case 'agent-platform':
      return t('accounts.antigravity.agentPlatform', 'Google Agent Platform')
    default:
      return null
  }
}

function methodDescription(
  method: AntigravityChatAuthConfig['method'],
  t: Translate,
  gatewayAvailable: boolean
): string {
  switch (method) {
    case 'oauth-personal':
      return gatewayAvailable
        ? t('accounts.antigravity.gatewayOption', 'Your configured Antigravity gateway')
        : t('accounts.antigravity.personalOption', 'Shared with agy in the terminal')
    case 'oauth-business':
      return t('accounts.antigravity.enterpriseOption', "Your organization's license")
    case 'gemini-api-key':
      return t('accounts.antigravity.apiKeyOption', 'A key from Google AI Studio')
    case 'agent-platform':
      return t('accounts.antigravity.agentPlatformOption', 'Your gcloud login (ADC)')
  }
}

/** The account types the host's Antigravity chat can sign in with; older hosts offer only Google's. */
export function AntigravityChatAuthMethodItems({
  keyAndAdc,
  gatewayAvailable = false
}: {
  keyAndAdc: boolean
  gatewayAvailable?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {(keyAndAdc ? ALL_METHODS : GOOGLE_METHODS).map((method) => (
        <SelectItem
          key={method}
          value={method}
          description={methodDescription(method, t, gatewayAvailable)}
        >
          {antigravityChatAuthMethodLabel(method, t, { gateway: gatewayAvailable })}
        </SelectItem>
      ))}
    </>
  )
}
