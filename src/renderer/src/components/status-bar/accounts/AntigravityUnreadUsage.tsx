import React from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  InactiveAntigravityRead,
  InactiveAntigravityReadStatus,
  ProviderRateLimits
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { readingNeedsSignIn } from '#shared/agent-usage/rate-limits/usage-sign-out'
import { formatRateLimitUserFacingError } from '#shared/agent-usage/status-copy/rate-limit-user-facing-error'
import { getProviderUsageErrorMessage } from '#shared/agent-usage/status-copy/usage-error-copy'
import { UsageReadingTooltip } from '../usage/UsageReadingTooltip'
import { AccountUsageReading, AccountUsageUnavailable } from './AccountUsageGauge'
import { AccountSignedOutNote } from './claude-account-card-sign-in'

type UnreadStatus = InactiveAntigravityReadStatus | undefined

function unavailableReason(status: UnreadStatus, t: Translate): string | undefined {
  switch (status) {
    case 'not-read':
      return t('accounts.usageRead.notReadInactive', 'Updates when this account is active')
    case 'unsupported-sign-in':
      return t('accounts.usageRead.unsupportedSignIn', 'Usage shows only for Google sign-ins')
    case 'old-agy':
      return t('accounts.usageRead.oldAgy', "Update agy to read this account's usage")
    case 'sign-in-hold':
    case 'failed':
    case 'reading':
    case undefined:
      return undefined
  }
}

/** Each row's unread state as its host publishes it; null when an older or unreachable host can't say. */
export function antigravityUnreadStatusResolver(
  reads: InactiveAntigravityRead[] | undefined
): (accountId: string) => UnreadStatus | null {
  if (!reads) {
    return () => null
  }
  const byId = new Map(reads.map((read) => [read.accountId, read.status]))
  return (accountId) => byId.get(accountId)
}

/** Whether the login in use is proven signed out, not merely unread or failing to refresh. */
export function isAntigravitySignedOut(limits: ProviderRateLimits): boolean {
  return (
    limits.status !== 'ok' &&
    // Why: while accounts switch, the pending reading carries the previous login's sign-out.
    (limits.status !== 'fetching' || limits.usageMetadata?.account !== undefined) &&
    !limits.usageMetadata?.unverifiableOwner &&
    readingNeedsSignIn(limits)
  )
}

/** Says only the state: this app cannot sign in to Antigravity from the account list. */
function AntigravitySignedOut({ why }: { why: string }): React.JSX.Element {
  return (
    <UsageReadingTooltip read={() => why} title={why}>
      <span className="flex justify-end">
        <AccountSignedOutNote />
        <span className="sr-only">{why}</span>
      </span>
    </UsageReadingTooltip>
  )
}

/** The row of the account in use when its login is proven signed out. */
export function AntigravityLiveSignedOut({
  limits
}: {
  limits: ProviderRateLimits
}): React.JSX.Element {
  const t = useTranslate()
  const why =
    (limits.status === 'unavailable' && formatRateLimitUserFacingError(limits.error, t)) ||
    getProviderUsageErrorMessage(limits, t)
  return <AntigravitySignedOut why={why} />
}

/** An inactive Antigravity row without a reading: signed out, its read is in flight, or why it ended empty. */
export function AntigravityUnreadUsage({ status }: { status: UnreadStatus }): React.JSX.Element {
  const t = useTranslate()
  if (status === 'sign-in-hold') {
    return (
      <AntigravitySignedOut
        why={t('accounts.usageRead.signInHold', 'Sign in to this account again to read its usage')}
      />
    )
  }
  return status === 'reading' ? (
    <AccountUsageReading />
  ) : (
    <AccountUsageUnavailable reason={unavailableReason(status, t)} />
  )
}
