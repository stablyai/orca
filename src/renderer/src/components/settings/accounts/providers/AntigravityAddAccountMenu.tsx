import { useTranslate } from '@/i18n/use-translate'
import { MenuItemBlockedReason } from '../../../ui/menu-item-blocked-reason'
import {
  AntigravityChatAuthMenuItem,
  AntigravityChatAuthMethodItems,
  antigravityChatAuthMethodHint
} from '../../../provider-accounts/AntigravityChatAuthMethodItems'
import type { AntigravityChatAuthMethod } from '../../../provider-accounts/use-antigravity-chat-auth'
import { SignInMenuRow, useSignInMenuCopy } from '../sign-in/sign-in-menu-row'
import { AddAccountDropdown } from '../add-account-dropdown'

/** The header `+`: Google sign-in, then other chat methods; open while any method is offered. */
export function AntigravityAddAccountMenu({
  provider,
  googleBlocked,
  pending = false,
  gateway,
  otherMethods,
  onGoogle,
  onPick
}: {
  provider: string
  googleBlocked: string | undefined
  gateway: boolean
  otherMethods: readonly AntigravityChatAuthMethod[]
  pending?: boolean
  onGoogle: (receive?: (url: string) => void) => void
  onPick: (method: Exclude<AntigravityChatAuthMethod, 'oauth-personal'>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const menu = useSignInMenuCopy(pending, onGoogle)
  const blockedReason = menu.copying ? undefined : googleBlocked
  const googleLabel = gateway
    ? t('accounts.antigravity.gateway', 'Configured gateway')
    : t('accounts.antigravity.signInGoogle', 'Sign in with Google')
  return (
    <AddAccountDropdown
      provider={provider}
      onOpenChange={menu.onOpenChange}
      disabledReason={otherMethods.length > 0 ? undefined : blockedReason}
    >
      <MenuItemBlockedReason
        reason={blockedReason ?? null}
        label={googleLabel}
        side="left"
        render={(blocked) =>
          gateway ? (
            <AntigravityChatAuthMenuItem
              {...blocked}
              label={googleLabel}
              hint={antigravityChatAuthMethodHint('oauth-personal', t, gateway)}
              onSelect={() => onGoogle()}
            />
          ) : (
            <SignInMenuRow
              {...blocked}
              label={googleLabel}
              onSignIn={() => onGoogle()}
              pending={pending}
              onCopy={menu.onCopy}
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
