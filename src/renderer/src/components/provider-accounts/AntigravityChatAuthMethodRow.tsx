import { useState } from 'react'
import { AlertCircle, MoreHorizontal, RefreshCw } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { AccountCard } from '../settings/accounts/account-card'
import { joinAccountDetails } from '../settings/accounts/scope/accounts-pane-runtime'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { AntigravityChatAuthMethodForm } from './AntigravityChatAuthMethodForm'
import { antigravityChatAuthMethodLabel } from './AntigravityChatAuthMethodItems'
import { antigravityChatBillingSource } from './antigravity-chat-billing-words'
import type { AntigravityChatAuth } from './use-antigravity-chat-auth'

/** The non-Google method the host's chats sign in with, as one row beside agy's Google accounts,
 *  or the open form that sets one up.
 *  It is not an account, so it has no Switch, no Active tag and no place in the account order;
 *  `indent` leaves the order handle's column empty so its name lines up with the accounts'. */
export function AntigravityChatAuthMethodRow({
  owner,
  auth,
  indent,
  onSaved
}: {
  owner: RuntimeClientTarget
  auth: AntigravityChatAuth
  indent: boolean
  onSaved: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const config = auth.config
  if (auth.editing) {
    return (
      <AntigravityChatAuthMethodForm
        key={auth.editing}
        owner={owner}
        auth={auth}
        method={auth.editing}
        onSaved={onSaved}
      />
    )
  }
  if (!config || config.method === 'oauth-personal') {
    return auth.error ? (
      <div data-settings-row="" className="flex items-center justify-between gap-3 py-3">
        <span role="alert" className="flex items-center gap-1.5 text-xs text-destructive">
          <AlertCircle className="size-3.5 shrink-0" />
          {auth.error}
        </span>
        <Button size="xs" variant="ghost-muted" onClick={auth.retry}>
          <RefreshCw />
          {t('accounts.antigravity.retry', 'Retry')}
        </Button>
      </div>
    ) : null
  }
  const method = config.method
  const name = antigravityChatAuthMethodLabel(method, t) ?? method
  const billing = antigravityChatBillingSource(method, t)
  const detail =
    method === 'gemini-api-key'
      ? joinAccountDetails([
          t('accounts.antigravity.chatsUseKey', 'New chats use this key'),
          billing?.detail
        ])
      : joinAccountDetails([
          method === 'oauth-business'
            ? t('accounts.antigravity.chatsUseActive', 'New chats use the active account')
            : t('accounts.antigravity.chatsUseLogin', 'New chats use this login'),
          config.gcpProject,
          method === 'oauth-business' ? config.gcpLocation : billing?.detail
        ])
  const switchToGoogle = (): void => {
    setError(null)
    auth.save({ method: 'oauth-personal' }).then(
      (current) => current && onSaved(),
      (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause))
    )
  }
  const moreLabel = t('accounts.rowMenu.moreActionsFor', 'More actions for {{label}}', {
    label: name
  })
  return (
    <AccountCard
      title={name}
      orderHandle={indent ? <span hidden /> : undefined}
      detail={
        (error ?? auth.error) ? (
          <span role="alert" className="text-destructive">
            {error ?? auth.error}
          </span>
        ) : (
          detail
        )
      }
      actions={
        <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost-muted-inset"
                  size="icon-toolbar"
                  disabled={auth.pending}
                  aria-label={moreLabel}
                >
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            {!open && (
              <TooltipContent side="top" sideOffset={4}>
                {t('accounts.rowMenu.moreActions', 'More actions')}
              </TooltipContent>
            )}
          </Tooltip>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => auth.edit(method)}>
              {method === 'gemini-api-key'
                ? t('accounts.antigravity.replaceKeyMenu', 'Replace key…')
                : t('accounts.antigravity.editSettingsMenu', 'Edit settings…')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={switchToGoogle}>
              {t('accounts.antigravity.useGoogleInstead', 'Use Google account instead')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      }
    />
  )
}
