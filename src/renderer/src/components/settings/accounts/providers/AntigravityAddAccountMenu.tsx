import { useTranslate } from '@/i18n/use-translate'
import { MenuItemBlockedReason } from '../../../ui/menu-item-blocked-reason'
import {
  AntigravityChatAuthMenuItem,
  AntigravityChatAuthMethodItems,
  antigravityChatAuthMethodHint
} from '../../../provider-accounts/AntigravityChatAuthMethodItems'
import type { AntigravityChatAuthMethod } from '../../../provider-accounts/use-antigravity-chat-auth'
import { SignInMenuRow } from '../sign-in/sign-in-menu-row'
import { AddAccountDropdown } from '../add-account-dropdown'

/** The header `+`: Google sign-in, then other chat methods; open while any method is offered. */
export function AntigravityAddAccountMenu({
  provider,
  googleBlocked,
  gateway,
  otherMethods,
  onGoogle,
  onPick
}: {
  provider: string
  googleBlocked: string | undefined
  gateway: boolean
  otherMethods: readonly AntigravityChatAuthMethod[]
  onGoogle: (copyLink: boolean) => void
  onPick: (method: Exclude<AntigravityChatAuthMethod, 'oauth-personal'>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const googleLabel = gateway
    ? t('accounts.antigravity.gateway', 'Configured gateway')
    : t('accounts.antigravity.signInGoogle', 'Sign in with Google')
  return (
    <AddAccountDropdown
      provider={provider}
      disabledReason={otherMethods.length > 0 ? undefined : googleBlocked}
    >
      <MenuItemBlockedReason
        reason={googleBlocked ?? null}
        label={googleLabel}
        side="left"
        render={(blocked) =>
          gateway ? (
            <AntigravityChatAuthMenuItem
              {...blocked}
              label={googleLabel}
              hint={antigravityChatAuthMethodHint('oauth-personal', t, gateway)}
              onSelect={() => onGoogle(false)}
            />
          ) : (
            <SignInMenuRow
              {...blocked}
              label={googleLabel}
              onSignIn={() => onGoogle(false)}
              onCopy={() => onGoogle(true)}
            />
          )
        }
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
