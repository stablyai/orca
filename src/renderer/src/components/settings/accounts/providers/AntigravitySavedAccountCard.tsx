import { AlertCircle, Network, Trash2 } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Translate } from '@/i18n/use-translate'
import type { AntigravityAccountSummary } from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { getOptionalEmailAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { AccountCard } from '../account-card'
import { AccountRenameButton } from '../account-rename-button'
import { AccountRowActionButton } from '../provider-account-list'
import { Button } from '../../../ui/button'
import { joinAccountDetails } from '../scope/accounts-pane-runtime'

export function AntigravitySavedAccountCard({
  account,
  orderHandle,
  active,
  adc,
  expiredTag,
  expired,
  cardError,
  signInAlert,
  note,
  busy,
  renaming,
  signInAgain,
  savedAccountFallback,
  t,
  onSelect,
  onRemove,
  onRename,
  onConfigureProxy
}: {
  account: AntigravityAccountSummary
  orderHandle?: React.ReactNode
  active: boolean
  adc: boolean
  expiredTag: string
  expired: boolean
  cardError: React.ReactNode
  signInAlert: React.ReactNode
  note: string | null
  busy: boolean
  renaming: boolean
  signInAgain: React.ReactNode
  savedAccountFallback: string
  t: Translate
  onSelect: () => void
  onRemove: () => void
  onRename?: () => void
  onConfigureProxy?: () => void
}): React.JSX.Element {
  const title = getOptionalEmailAccountPrimaryLabel(account, savedAccountFallback)
  const namedEmail = account.email && title !== account.email ? account.email : null
  const subtitle = joinAccountDetails([namedEmail, note])
  const invalidProxyTag = t('accounts.antigravity.invalidProxy', 'Invalid proxy')
  const proxyButton = onConfigureProxy ? (
    <AccountRowActionButton
      icon={<Network className="size-3.5" />}
      label={t('accounts.antigravity.configureProxy', 'Configure proxy')}
      disabled={busy}
      onClick={(event) => {
        event.stopPropagation()
        onConfigureProxy()
      }}
    />
  ) : null
  const renameButton = onRename ? (
    <AccountRenameButton t={t} disabled={busy} pending={renaming} onRename={onRename} />
  ) : null
  const secondaryAction = expired ? (
    signInAgain
  ) : active ? null : (
    <AccountRowActionButton
      icon={<Trash2 className="size-3.5" />}
      label={t('accounts.antigravity.remove', 'Remove')}
      disabled={busy}
      destructive
      onClick={(event) => {
        event.stopPropagation()
        onRemove()
      }}
    />
  )
  const hasDetail = Boolean(
    cardError || (expired && signInAlert) || subtitle || account.proxyDisplay
  )
  return (
    <AccountCard
      orderHandle={orderHandle}
      title={title}
      active={active && !adc && !expired}
      attention={expired ? expiredTag : account.proxyInvalid ? invalidProxyTag : undefined}
      detail={
        hasDetail ? (
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
            {cardError ?? (expired ? signInAlert : null)}
            {subtitle ? (
              <span className="truncate" title={subtitle}>
                {subtitle}
              </span>
            ) : null}
            {account.proxyDisplay ? (
              <span
                className="truncate font-mono text-2xs text-muted-foreground"
                title={account.proxyDisplay}
              >
                {subtitle ? `· ${account.proxyDisplay}` : account.proxyDisplay}
              </span>
            ) : null}
          </span>
        ) : undefined
      }
      onSelect={onSelect}
      selectDisabled={busy}
      actions={
        proxyButton || renameButton || secondaryAction ? (
          <>
            {proxyButton}
            {renameButton}
            {secondaryAction}
          </>
        ) : null
      }
    />
  )
}

export function AntigravityReauthButton({
  disabled,
  label,
  onClick
}: {
  disabled: boolean
  label: string
  onClick: () => void
}): React.JSX.Element {
  return (
    <Button
      size="xs"
      variant="outline"
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation()
        onClick()
      }}
    >
      {label}
    </Button>
  )
}

export function DetailLines({ children }: { children: ReactNode }): React.JSX.Element {
  return <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">{children}</span>
}

export function ActionError({ message }: { message: string }): React.JSX.Element {
  return (
    <span role="alert" className="flex min-w-0 items-center gap-1.5 text-destructive">
      <AlertCircle className="size-3 shrink-0" />
      {message}
    </span>
  )
}
