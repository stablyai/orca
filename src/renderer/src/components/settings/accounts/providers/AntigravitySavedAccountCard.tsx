import { Trash2 } from 'lucide-react'
import type { Translate } from '@/i18n/use-translate'
import type { AntigravityAccountSummary } from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { getOptionalEmailAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { AccountCard } from '../account-card'
import { AccountPauseButton } from '../account-pause-button'
import { AccountRenameButton } from '../account-rename-button'
import { AccountRowActionButton } from '../provider-account-list'
import { joinAccountDetails } from '../scope/accounts-pane-runtime'

export function AntigravitySavedAccountCard({
  account,
  orderHandle,
  active,
  paused = false,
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
  onTogglePause
}: {
  account: AntigravityAccountSummary
  orderHandle?: React.ReactNode
  active: boolean
  paused?: boolean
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
  onTogglePause?: () => void
}): React.JSX.Element {
  const title = getOptionalEmailAccountPrimaryLabel(account, savedAccountFallback)
  const namedEmail = account.email && title !== account.email ? account.email : null
  const subtitle = joinAccountDetails([namedEmail, note])
  const pauseButton = onTogglePause ? (
    <AccountPauseButton paused={paused} disabled={busy} onToggle={onTogglePause} t={t} />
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
  return (
    <AccountCard
      orderHandle={orderHandle}
      title={title}
      active={active && !adc && !expired}
      paused={paused}
      attention={expired ? expiredTag : undefined}
      detail={
        cardError || (expired && signInAlert) || subtitle ? (
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
            {cardError ?? (expired ? signInAlert : null)}
            {subtitle ? (
              <span className="truncate" title={subtitle}>
                {subtitle}
              </span>
            ) : null}
          </span>
        ) : undefined
      }
      onSelect={onSelect}
      selectDisabled={busy}
      actions={
        pauseButton || renameButton || secondaryAction ? (
          <>
            {pauseButton}
            {renameButton}
            {secondaryAction}
          </>
        ) : null
      }
    />
  )
}
