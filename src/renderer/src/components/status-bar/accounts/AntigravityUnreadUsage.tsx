import React from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  InactiveAntigravityRead,
  InactiveAntigravityReadStatus
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { AccountUsageReading, AccountUsageUnavailable } from './AccountUsageGauge'

type UnreadStatus = InactiveAntigravityReadStatus | undefined

function unavailableReason(status: UnreadStatus, t: Translate): string | undefined {
  switch (status) {
    case 'not-read':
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

/** Why an inactive account shows no usage, in words. */
export function antigravityUnreadReason(
  status: InactiveAntigravityReadStatus,
  t: Translate
): string {
  return (
    unavailableReason(status, t) ??
    (status === 'reading'
      ? t('accounts.usageRead.reading', 'Reading usage…')
      : t('accounts.usageRead.failed', "Orca couldn't read this account's usage"))
  )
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

/** An inactive Antigravity row without a reading: its read is in flight, or why it ended empty. */
export function AntigravityUnreadUsage({ status }: { status: UnreadStatus }): React.JSX.Element {
  const t = useTranslate()
  return status === 'reading' ? (
    <AccountUsageReading />
  ) : (
    <AccountUsageUnavailable reason={unavailableReason(status, t)} />
  )
}
