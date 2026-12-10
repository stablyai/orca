import { getIntlLocale } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { validResetAt } from './usage-reset-caption'

type CreditBalance = NonNullable<ProviderRateLimits['creditBalance']>

export function formatCreditBalance(balance: CreditBalance, t: Translate): string {
  return t('usage.creditBalance.remaining', '{{amount}} credits left', {
    amount: balance.remaining.toLocaleString(getIntlLocale(), { maximumFractionDigits: 6 })
  })
}

export function formatCreditExpiry(balance: CreditBalance, t: Translate): string | null {
  const expiry = validResetAt(balance.expiresAt)
  return expiry === null
    ? null
    : t('usage.creditBalance.nextExpiry', 'Next credits expire {{time}}', {
        time: new Intl.DateTimeFormat(getIntlLocale(), {
          dateStyle: 'medium',
          timeStyle: 'short'
        }).format(expiry)
      })
}
