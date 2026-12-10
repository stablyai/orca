import React from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { InactiveAntigravityReadStatus } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { AccountUsageReading, AccountUsageUnavailable } from './AccountUsageGauge'

function unavailableReason(
  status: InactiveAntigravityReadStatus | undefined,
  t: Translate
): string | undefined {
  switch (status) {
    case 'sign-in-hold':
      return t('accounts.usageRead.signInHold', 'Sign in to this account again to read its usage')
    case 'unsupported-sign-in':
      return t('accounts.usageRead.unsupportedSignIn', 'Usage shows only for Google sign-ins')
    case 'old-agy':
      return t('accounts.usageRead.oldAgy', "Update agy to read this account's usage")
    default:
      return undefined
  }
}

/** An inactive Antigravity row without a reading: its read is in flight, or why it ended empty. */
export function AntigravityUnreadUsage({
  status
}: {
  status: InactiveAntigravityReadStatus | undefined
}): React.JSX.Element {
  const t = useTranslate()
  return status === 'reading' ? (
    <AccountUsageReading />
  ) : (
    <AccountUsageUnavailable reason={unavailableReason(status, t)} />
  )
}
