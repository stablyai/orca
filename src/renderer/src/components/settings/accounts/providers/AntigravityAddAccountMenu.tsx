import { useTranslate } from '@/i18n/use-translate'
import { DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { MenuItemBlockedReason } from '@/components/ui/menu-item-blocked-reason'
import {
  AntigravityChatAuthMenuItem,
  AntigravityChatAuthMethodItems,
  antigravityChatAuthMethodHint
} from '@/components/provider-accounts/AntigravityChatAuthMethodItems'
import type { AntigravityOtherChatAuthMethod } from '@/components/provider-accounts/use-antigravity-chat-auth'
import { AddAccountDropdown } from '../add-account-dropdown'

/** + opens the Google sign-in, which offers the other methods too. It is a menu only where that
 *  sign-in is blocked but another method isn't, or where a gateway stands in for Google. */
export function AntigravityAddAccountMenu({
  provider,
  googleBlocked,
  working,
  gateway,
  otherMethods,
  onSignIn,
  onPick
}: {
  provider: string
  googleBlocked: string | undefined
  /** The block is a sign-in or read that ends by itself, so + only waits for it. */
  working: boolean
  gateway: boolean
  otherMethods: readonly AntigravityOtherChatAuthMethod[]
  onSignIn: () => void
  onPick: (method: AntigravityOtherChatAuthMethod) => void
}): React.JSX.Element {
  const t = useTranslate()
  if (googleBlocked ? working || otherMethods.length === 0 : !gateway) {
    return (
      <AddAccountDropdown provider={provider} disabledReason={googleBlocked} onAdd={onSignIn} />
    )
  }
  const label = gateway
    ? t('accounts.antigravity.gateway', 'Configured gateway')
    : t('accounts.antigravity.signInGoogle', 'Sign in with Google')
  return (
    <AddAccountDropdown provider={provider}>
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
      {otherMethods.length > 0 ? <DropdownMenuSeparator /> : null}
      <AntigravityChatAuthMethodItems methods={otherMethods} onPick={onPick} />
    </AddAccountDropdown>
  )
}
