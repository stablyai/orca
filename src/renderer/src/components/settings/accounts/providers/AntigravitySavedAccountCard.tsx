import { LogIn } from 'lucide-react'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
import type { Translate } from '@/i18n/use-translate'
import type { AntigravityAccountSummary } from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { getOptionalEmailAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { Button } from '../../../ui/button'
import { AccountCard } from '../account-card'
import { AccountCardUsage, AccountUsageDetails } from '../account-card-usage'
import type {
  InactiveAntigravityReadStatus,
  ProviderRateLimits
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { AntigravityUnreadUsage } from '../../../status-bar/accounts/AntigravityUnreadUsage'
import { formatTimeAgo } from '../../../status-bar/usage/provider-usage-labels'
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
  needsReauth = false,
  profileMode = false,
  drifted,
  selecting,
  limits,
  unreadStatus,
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
  needsReauth?: boolean
  profileMode?: boolean
  drifted: boolean
  selecting: boolean
  limits?: ProviderRateLimits
  /** Why an inactive account has no reading, once its host has tried; nullish otherwise. */
  unreadStatus: InactiveAntigravityReadStatus | undefined | null
  paused?: boolean
  adc: boolean
  expiredTag: string
  expired: boolean
  cardError: React.ReactNode
  signInAlert: React.ReactNode
  note: string | null
  busy: boolean
  rename?: AntigravityAccountRename
  signInAgain?: { disabled: boolean; pending?: boolean; onClick: () => void }
  savedAccountFallback: string
  t: Translate
  onSelect: () => void
  onRemove: () => void
  onTogglePause?: () => void
}): React.JSX.Element {
  const title = getOptionalEmailAccountPrimaryLabel(account, savedAccountFallback)
  const fallbackLabel = account.email ?? savedAccountFallback
  const namedEmail = account.email && title !== account.email ? account.email : null
  const label = joinAccountDetails([
    t('accounts.antigravity.title', 'Antigravity'),
    title,
    namedEmail
  ])
  const rowLimits = needsReauth ? undefined : limits
  const lastRead =
    !active && !needsReauth && !note && rowLimits?.updatedAt
      ? t('accounts.antigravity.lastReadAgo', 'Last read {{time}}', {
          time: formatTimeAgo(rowLimits.updatedAt, t)
        })
      : null
  const subtitle =
    needsReauth && cardError ? namedEmail : joinAccountDetails([namedEmail, note ?? lastRead])
  const canRemove = profileMode ? true : !expired && !active
  const isEditing = rename?.editingId === account.id
  const renaming = rename?.pendingIds.has(account.id) === true
  const signInAgainLabel = t('accounts.antigravity.signInAgain', 'Sign in again')
  const reauth = needsReauth || expired
  const menuSignInAgain = !reauth && signInAgain
  const current = active && !drifted && !adc && !expired
  const canReapply = current && !needsReauth
  const moreMenu =
    canReapply || rename || menuSignInAgain || onTogglePause || canRemove ? (
      <AccountRowMoreMenu
        accountLabel={label}
        reapply={canReapply ? { disabled: busy || isEditing, onSelect } : undefined}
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
                pending: signInAgain.pending,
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
      accountId={account.id}
      orderHandle={orderHandle}
      stackActions={reauth}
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
      active={current}
      label={label}
      usage={
        rowLimits ? (
          <AccountCardUsage
            provider="antigravity"
            reading={rowLimits}
            isRefreshing={false}
            paused={paused}
            t={t}
          />
        ) : !active && !needsReauth && unreadStatus != null ? (
          paused ? (
            <span className="opacity-60">
              <AntigravityUnreadUsage status={unreadStatus} />
            </span>
          ) : (
            <AntigravityUnreadUsage status={unreadStatus} />
          )
        ) : undefined
      }
      info={
        needsReauth ? (
          <div>{t('auto.components.settings.AccountsPane.93c47b333a', 'Needs sign-in')}</div>
        ) : (
          rowLimits && <AccountUsageDetails limits={rowLimits} />
        )
      }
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
      onSelect={needsReauth || (expired && signInAgain) ? undefined : onSelect}
      selecting={selecting}
      selectDisabled={busy}
      actions={
        (reauth && signInAgain) || moreMenu ? (
          <>
            {reauth && signInAgain ? (
              <Button
                type="button"
                size={needsReauth ? 'toolbar' : 'xs'}
                variant="outline"
                aria-label={profileMode ? `${signInAgainLabel} · ${label}` : undefined}
                disabled={busy || signInAgain.disabled}
                onClick={(event) => {
                  event.stopPropagation()
                  signInAgain.onClick()
                }}
              >
                {signInAgain.pending ? <LoadingSpinner className="size-3.5" /> : <LogIn />}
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
