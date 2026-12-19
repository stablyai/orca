import { ChevronDown, Plus } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '../../../ui/dropdown-menu'
import { AntigravityChatAuthMethodItems } from '../../../provider-accounts/AntigravityChatAuthMethodItems'
import type { AntigravityChatAuthMethod } from '../../../provider-accounts/use-antigravity-chat-auth'
import { AccountRowActionButton } from '../provider-account-list'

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
    : t('accounts.directory.addProvider', 'Add {{provider}} account', { provider })
  return (
    <>
      <AccountRowActionButton
        className="size-8"
        label={googleBlocked ?? label}
        disabled={Boolean(googleBlocked)}
        icon={<Plus className="size-4" />}
        onClick={onSignIn}
      />
      {otherMethods.length > 0 && (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost-muted-inset"
              size="icon-xs"
              className="-ml-1 h-8 w-5"
              aria-label={t('accounts.claude.moreSignInOptions', 'More sign-in options')}
            >
              <ChevronDown />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <AntigravityChatAuthMethodItems
              divider={false}
              methods={otherMethods}
              onPick={(method) => {
                if (method !== 'oauth-personal') {
                  onPick(method)
                }
              }}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  )
}
