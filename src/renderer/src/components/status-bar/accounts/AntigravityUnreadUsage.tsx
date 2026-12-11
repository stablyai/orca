import React from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  InactiveAntigravityRead,
  InactiveAntigravityReadStatus
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { AccountUsageReading, AccountUsageUnavailable } from './AccountUsageGauge'

type UnreadStatus = InactiveAntigravityReadStatus | 'not-read-inactive' | undefined

function unavailableReason(status: UnreadStatus, t: Translate): string | undefined {
  switch (status) {
    case 'not-read-inactive':
      return t('accounts.usageRead.notReadInactive', 'Updates when this account is active')
    case 'sign-in-hold':
      return t('accounts.usageRead.signInHold', 'Sign in to this account again to read its usage')
    case 'unsupported-sign-in':
      return t('accounts.usageRead.unsupportedSignIn', 'Usage shows only for Google sign-ins')
    case 'old-agy':
      return t('accounts.usageRead.oldAgy', "Update agy to read this account's usage")
    case 'failed':
    case 'reading':
    case undefined:
      return undefined
  }
}

/** Each row's unread state; null when an older or unreachable host can't say. */
export function antigravityUnreadStatusResolver(
  local: boolean,
  readsInactive: boolean,
  reads: InactiveAntigravityRead[] | undefined
): (accountId: string) => UnreadStatus | null {
  if (local && !readsInactive) {
    return () => 'not-read-inactive'
  }
  if (!reads) {
    return () => null
  }
  const byId = new Map(reads.map((read) => [read.accountId, read.status]))
  return (accountId) => byId.get(accountId)
}

/** An inactive Antigravity row without a reading: its read is in flight, or why it ended empty. */
export function AntigravityUnreadUsage({ status }: { status: UnreadStatus }): React.JSX.Element {
  const t = useTranslate()
  return status === 'reading' ? (
    <AccountUsageReading />
  ) : (
    <AccountUsageUnavailable reason={unavailableReason(status, t)} />
  )
}
