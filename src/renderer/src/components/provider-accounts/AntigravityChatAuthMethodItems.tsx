import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { AntigravityChatAuthConfig } from '../../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { DropdownMenuItem, DropdownMenuSeparator } from '../ui/dropdown-menu'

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

export function antigravityChatAuthMethodHint(
  method: AntigravityChatAuthConfig['method'],
  t: Translate,
  gatewayAvailable: boolean
): string {
  switch (method) {
    case 'oauth-personal':
      return gatewayAvailable
        ? t('accounts.antigravity.gatewayOption', 'Your configured Antigravity gateway')
        : t('accounts.antigravity.personalOption', 'Your personal Google AI plan')
    case 'oauth-business':
      return t('accounts.antigravity.enterpriseOption', "Your organization's license")
    case 'gemini-api-key':
      return t('accounts.antigravity.apiKeyOption', 'A key from Google AI Studio')
    case 'agent-platform':
      return t('accounts.antigravity.agentPlatformOption', 'Your gcloud login (ADC)')
  }
}

/** A menu item with the method's one-line hint under its name. */
export function AntigravityChatAuthMenuItem({
  label,
  hint,
  ...props
}: Omit<React.ComponentProps<typeof DropdownMenuItem>, 'children'> & {
  label: string
  hint: string
}): React.JSX.Element {
  return (
    <DropdownMenuItem {...props}>
      <span className="flex min-w-0 flex-col">
        <span>{label}</span>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </span>
    </DropdownMenuItem>
  )
}

/** The methods besides a Google account the host's chats can sign in with, under a divider. */
export function AntigravityChatAuthMethodItems({
  methods,
  divider = true,
  onPick
}: {
  divider?: boolean
  methods: readonly AntigravityChatAuthConfig['method'][]
  onPick: (method: AntigravityChatAuthConfig['method']) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (methods.length === 0) {
    return null
  }
  return (
    <>
      {divider && <DropdownMenuSeparator />}
      {methods.map((method) => (
        <AntigravityChatAuthMenuItem
          key={method}
          label={antigravityChatAuthMethodLabel(method, t) ?? method}
          hint={antigravityChatAuthMethodHint(method, t, false)}
          onSelect={() => onPick(method)}
        />
      ))}
    </>
  )
}
