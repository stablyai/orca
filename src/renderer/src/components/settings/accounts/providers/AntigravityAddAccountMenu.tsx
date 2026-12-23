import { useTranslate } from '@/i18n/use-translate'
import { MenuItemBlockedReason } from '../../../ui/menu-item-blocked-reason'
import {
  AntigravityChatAuthMenuItem,
  AntigravityChatAuthMethodItems,
  antigravityChatAuthMethodHint
} from '../../../provider-accounts/AntigravityChatAuthMethodItems'
import type { AntigravityChatAuthMethod } from '../../../provider-accounts/use-antigravity-chat-auth'
import { AddAccountDropdown } from '../add-account-dropdown'

export function AntigravityAddAccountMenu({
  provider,
  googleBlocked,
  gateway,
  otherMethods,
  onSignIn,
  onPick
}: {
  provider: string
  googleBlocked: string | undefined
  gateway: boolean
  otherMethods: readonly AntigravityChatAuthMethod[]
  onSignIn: () => void
  onPick: (method: Exclude<AntigravityChatAuthMethod, 'oauth-personal'>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = gateway
    ? t('accounts.antigravity.gateway', 'Configured gateway')
    : t('accounts.antigravity.signInGoogle', 'Sign in with Google')
  return (
    <AddAccountDropdown
      provider={provider}
      disabledReason={otherMethods.length > 0 ? undefined : googleBlocked}
    >
      <MenuItemBlockedReason
        reason={googleBlocked ?? null}
        label={label}
        side="left"
        render={(blocked) => (
          <AntigravityChatAuthMenuItem
            {...blocked}
            label={label}
            hint={antigravityChatAuthMethodHint('oauth-personal', t, gateway)}
            onSelect={onSignIn}
          />
        )}
      />
      <AntigravityChatAuthMethodItems
        methods={otherMethods}
        onPick={(method) => {
          if (method !== 'oauth-personal') {
            onPick(method)
          }
        }}
      />
    </AddAccountDropdown>
  )
}
