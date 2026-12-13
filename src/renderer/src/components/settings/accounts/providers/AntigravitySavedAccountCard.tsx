import { LogIn } from 'lucide-react'
import type { Translate } from '@/i18n/use-translate'
import type { AntigravityAccountSummary } from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { getOptionalEmailAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { Button } from '../../../ui/button'
import { AccountCard } from '../account-card'
import { AccountNameInlineEdit } from '../account-name-inline-edit'
import { AccountRowMoreMenu } from '../account-row-more-menu'
import { joinAccountDetails } from '../scope/accounts-pane-runtime'

export type AntigravityAccountRename = {
  editingId: string | null
  pendingIds: ReadonlySet<string>
  start: (account: AntigravityAccountSummary) => void
  save: (account: AntigravityAccountSummary, displayName: string) => void
  cancel: (account: AntigravityAccountSummary) => void
}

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
  rename,
  signInAgain,
  savedAccountFallback,
  t,
  onSelect,
  onRemove,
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
  rename?: AntigravityAccountRename
  signInAgain?: { disabled: boolean; onClick: () => void }
  savedAccountFallback: string
  t: Translate
  onSelect: () => void
  onRemove: () => void
  onTogglePause?: () => void
}): React.JSX.Element {
  const title = getOptionalEmailAccountPrimaryLabel(account, savedAccountFallback)
  const fallbackLabel = account.email ?? savedAccountFallback
  const namedEmail = account.email && title !== account.email ? account.email : null
  const subtitle = joinAccountDetails([namedEmail, note])
  const canRemove = !expired && !active
  const isEditing = rename?.editingId === account.id
  const renaming = rename?.pendingIds.has(account.id) === true
  const signInAgainLabel = t('accounts.antigravity.signInAgain', 'Sign in again')
  const menuSignInAgain = !expired && signInAgain
  const moreMenu =
    rename || menuSignInAgain || onTogglePause || canRemove ? (
      <AccountRowMoreMenu
        accountLabel={title}
        t={t}
        rename={
          rename
            ? { disabled: busy, pending: renaming, onRename: () => rename.start(account) }
            : undefined
        }
        signInAgain={
          menuSignInAgain
            ? {
                label: signInAgainLabel,
                disabled: busy || signInAgain.disabled,
                onSignInAgain: signInAgain.onClick
              }
            : undefined
        }
        pause={onTogglePause ? { paused, disabled: busy, onToggle: onTogglePause } : undefined}
        remove={
          canRemove
            ? {
                label: t('accounts.antigravity.remove', 'Remove'),
                disabled: busy,
                onRemove
              }
            : undefined
        }
      />
    ) : null
  return (
    <AccountCard
      orderHandle={orderHandle}
      title={
        isEditing && rename ? (
          <AccountNameInlineEdit
            displayName={account.displayName ?? null}
            fallbackLabel={fallbackLabel}
            t={t}
            onSave={(displayName) => rename.save(account, displayName)}
            onCancel={() => rename.cancel(account)}
          />
        ) : (
          title
        )
      }
      active={active && !adc && !expired}
      paused={paused}
      editing={isEditing}
      renaming={renaming}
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
        (expired && signInAgain) || moreMenu ? (
          <>
            {expired && signInAgain ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={busy || signInAgain.disabled}
                onClick={(event) => {
                  event.stopPropagation()
                  signInAgain.onClick()
                }}
              >
                <LogIn />
                {signInAgainLabel}
              </Button>
            ) : null}
            {moreMenu}
          </>
        ) : null
      }
    />
  )
}
