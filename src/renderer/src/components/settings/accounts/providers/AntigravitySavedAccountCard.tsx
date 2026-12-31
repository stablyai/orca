import type { Translate } from '@/i18n/use-translate'
import type { AccountSoftUsageCap } from '#shared/settings/soft-usage-caps'
import type { AntigravityAccountSummary } from '../../../../../../shared/agent-accounts/antigravity/antigravity-account-types'
import { getOptionalEmailAccountPrimaryLabel } from '../../../../../../shared/agent-accounts/managed-account-display-names'
import { AccountCard } from '../account-card'
import { AccountSoftUsageCapInfoLine, AccountSoftUsageCapTag } from '../AccountSoftUsageCapTag'
import { SignInAgainButton, type AccountProblem } from '../account-problem'
import { AccountCardUsage, AccountUsageDetails } from '../account-card-usage'
import { EmptyAccountUsage } from '../account-usage-empty'
import type {
  InactiveAntigravityReadStatus,
  ProviderRateLimits
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { antigravityUnreadReason } from '../../../status-bar/accounts/AntigravityUnreadUsage'
import { formatTimeAgo } from '../../../status-bar/usage/provider-usage-labels'
import { AccountNameInlineEdit } from '../account-name-inline-edit'
import { AccountRowMoreMenu } from '../account-row-more-menu'
import { joinAccountDetails } from '../scope/accounts-pane-runtime'

export type AntigravityAccountRename = {
  editingId: string | null
  pendingIds: ReadonlySet<string>
  start: (account: AntigravityAccountSummary) => void
  save: (account: AntigravityAccountSummary, displayName: string) => Promise<void>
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
  softCap,
  onEditSoftCap,
  adc,
  expiredOn,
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
  softCap?: AccountSoftUsageCap
  onEditSoftCap?: () => void
  adc: boolean
  /** "Expired 12/19/2026" while this account's login must be renewed. */
  expiredOn: string | null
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
  const expired = expiredOn !== null
  // Without a button to say it, the row itself says the login has expired.
  const detail = joinAccountDetails([note, signInAgain ? null : expiredOn])
  // An inactive account's host says when its login no longer reads usage.
  const heldOut = !active && unreadStatus === 'sign-in-hold'
  const unreadReason = unreadStatus == null ? null : antigravityUnreadReason(unreadStatus, t)
  const problem: AccountProblem | null = expired
    ? { lines: [expiredOn] }
    : heldOut && signInAgain && unreadReason
      ? { lines: [unreadReason] }
      : null
  const canRemove = !expired && !active
  const isEditing = rename?.editingId === account.id
  const renaming = rename?.pendingIds.has(account.id) === true
  const signInAgainLabel = t('accounts.antigravity.signInAgain', 'Sign in again')
  const menuSignInAgain = !problem && signInAgain
  const current = active && !drifted && !adc
  const moreMenu =
    rename || menuSignInAgain || onEditSoftCap || onTogglePause || canRemove ? (
      <AccountRowMoreMenu
        accountLabel={label}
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
        softCap={
          onEditSoftCap
            ? { hasCap: softCap !== undefined, disabled: busy, onEdit: onEditSoftCap }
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
      tags={
        softCap ? (
          <AccountSoftUsageCapTag cap={softCap} reading={limits} onEdit={onEditSoftCap} t={t} />
        ) : undefined
      }
      label={label}
      usage={
        limits ? (
          <AccountCardUsage provider="antigravity" reading={limits} isRefreshing={false} t={t} />
        ) : !active && unreadReason ? (
          <EmptyAccountUsage
            provider="antigravity"
            reason={unreadReason}
            loading={unreadStatus === 'reading'}
          />
        ) : undefined
      }
      info={
        limits ? (
          <>
            <AccountSoftUsageCapInfoLine cap={softCap} t={t} />
            <AccountUsageDetails limits={limits} />
          </>
        ) : !active && unreadReason ? (
          <>
            <AccountSoftUsageCapInfoLine cap={softCap} t={t} />
            {unreadReason}
          </>
        ) : softCap ? (
          <AccountSoftUsageCapInfoLine cap={softCap} t={t} />
        ) : undefined
      }
      problem={problem}
      paused={paused}
      editing={isEditing}
      renaming={renaming}
      notes={[lastRead]}
      email={namedEmail}
      detail={
        cardError || (expired && signInAlert) ? (
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
            {cardError ?? signInAlert}
            {detail}
          </span>
        ) : (
          detail || undefined
        )
      }
      onSelect={expired && signInAgain ? undefined : onSelect}
      selecting={selecting}
      selectDisabled={busy}
      action={
        problem && signInAgain ? (
          <SignInAgainButton
            identity={label}
            problem={problem}
            disabled={busy || signInAgain.disabled}
            onSignIn={signInAgain.onClick}
          />
        ) : undefined
      }
      menu={moreMenu}
    />
  )
}
