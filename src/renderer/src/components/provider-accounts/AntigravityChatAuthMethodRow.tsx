import { useState } from 'react'
import { AlertCircle, MoreHorizontal, RefreshCw } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Button } from '../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { LoadingSpinner } from '../ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'
import { AccountCard } from '../settings/accounts/account-card'
import { joinAccountDetails } from '../settings/accounts/scope/accounts-pane-runtime'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { errorMessage } from '#shared/errors/error-message'
import { AntigravityChatAuthMethodForm } from './AntigravityChatAuthMethodForm'
import { antigravityChatAuthMethodLabel } from './AntigravityChatAuthMethodItems'
import { antigravityChatBillingSource } from './antigravity-chat-billing-words'
import type { AntigravityChatAuth } from './use-antigravity-chat-auth'

/** The non-Google chat method as one row (no Switch, Active or order) or its open form. */
export function AntigravityChatAuthMethodRow({
  owner,
  auth
}: {
  owner: RuntimeClientTarget
  auth: AntigravityChatAuth
}): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  // A failed switch belongs to the method it failed on; any later save or read replaces it.
  const [failed, setError] = useState<{ on: unknown; message: string } | null>(null)
  const config = auth.config
  const error = failed?.on === config ? failed.message : null
  if (auth.editing) {
    return (
      <AntigravityChatAuthMethodForm
        key={auth.editing}
        owner={owner}
        auth={auth}
        method={auth.editing}
        onSaved={(applied) => applied || setError(null)}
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
    auth
      .save({ method: 'oauth-personal' })
      .catch((cause: unknown) => setError({ on: config, message: errorMessage(cause) }))
  }
  const moreLabel = t('accounts.rowMenu.moreActionsFor', 'More actions for {{label}}', {
    label: name
  })
  return (
    <AccountCard
      title={name}
      detail={
        (error ?? auth.error) ? (
          <span role="alert" className="text-destructive">
            {error ?? auth.error}
          </span>
        ) : (
          detail
        )
      }
      menu={
        <DropdownMenu
          modal={false}
          open={open}
          onOpenChange={(next) => setOpen(next && !auth.pending)}
        >
          <span role="status" className="sr-only">
            {auth.pending ? t('settings.repositoryFormatter.saving', 'Saving…') : null}
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost-muted-inset"
                  size="icon-toolbar"
                  // Not `disabled`: focus returns here when the menu closes while the switch saves.
                  aria-disabled={auth.pending || undefined}
                  // Also keeps the button in view while saving; see ACCOUNT_ROW_REVEAL_CLASS.
                  aria-busy={auth.pending || undefined}
                  className="relative aria-disabled:cursor-default aria-disabled:opacity-100"
                  aria-label={moreLabel}
                >
                  <MoreHorizontal
                    className={cn(
                      'size-4',
                      auth.pending && 'opacity-0 transition-opacity delay-200 duration-0'
                    )}
                  />
                  {auth.pending && (
                    <span className="absolute inline-flex transition-opacity delay-200 duration-0 starting:opacity-0">
                      <LoadingSpinner className="size-4" />
                    </span>
                  )}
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
