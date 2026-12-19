import { useTranslate } from '@/i18n/use-translate'
import { MenuItemBlockedReason } from '../../../ui/menu-item-blocked-reason'
import {
  AntigravityChatAuthMenuItem,
  AntigravityChatAuthMethodItems,
  antigravityChatAuthMethodHint
} from '../../../provider-accounts/AntigravityChatAuthMethodItems'
import type { AntigravityChatAuthMethod } from '../../../provider-accounts/use-antigravity-chat-auth'
import { SignInMenuRow, type useSignInMenuCopy } from '../sign-in/sign-in-menu-row'
import { AddAccountDropdown } from '../add-account-dropdown'

/** The header `+`: Google sign-in, then other chat methods; open while any method is offered. */
export function AntigravityAddAccountMenu({
  provider,
  googleBlocked,
  menu,
  gateway,
  otherMethods,
  onPick
}: {
  provider: string
  googleBlocked: string | undefined
  gateway: boolean
  otherMethods: readonly AntigravityChatAuthMethod[]
  menu: ReturnType<typeof useSignInMenuCopy>
  onPick: (method: Exclude<AntigravityChatAuthMethod, 'oauth-personal'>) => void
}): React.JSX.Element {
  const t = useTranslate()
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
              onSelect={menu.onSignIn}
            />
          ) : (
            <SignInMenuRow
              {...blocked}
              label={googleLabel}
              onSignIn={menu.onSignIn}
              pending={menu.pending}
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
