import { LogIn } from 'lucide-react'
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
  const label = joinAccountDetails([
    t('accounts.antigravity.title', 'Antigravity'),
    title,
    namedEmail
  ])
  const lastRead =
    !active && !note && limits?.updatedAt
      ? t('accounts.antigravity.lastReadAgo', 'Last read {{time}}', {
          time: formatTimeAgo(limits.updatedAt, t)
        })
      : null
  const subtitle = joinAccountDetails([namedEmail, note ?? lastRead])
  const canRemove = !expired && !active
  const isEditing = rename?.editingId === account.id
  const renaming = rename?.pendingIds.has(account.id) === true
  const signInAgainLabel = t('accounts.antigravity.signInAgain', 'Sign in again')
  const menuSignInAgain = !expired && signInAgain
  const current = active && !drifted && !adc && !expired
  const moreMenu =
    current || rename || menuSignInAgain || onTogglePause || canRemove ? (
      <AccountRowMoreMenu
        accountLabel={label}
        reapply={
          current ? { disabled: busy || isEditing, pending: selecting, onSelect } : undefined
        }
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
      accountId={account.id}
      orderHandle={orderHandle}
      stackActions={expired}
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
        limits ? (
          <AccountCardUsage
            provider="antigravity"
            reading={limits}
            isRefreshing={false}
            paused={paused}
            t={t}
          />
        ) : !active && unreadStatus != null ? (
          paused ? (
            <span className="opacity-60">
              <AntigravityUnreadUsage status={unreadStatus} />
            </span>
          ) : (
            <AntigravityUnreadUsage status={unreadStatus} />
          )
        ) : undefined
      }
      info={limits && <AccountUsageDetails limits={limits} />}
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
      onSelect={expired && signInAgain ? undefined : onSelect}
      selecting={selecting}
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
