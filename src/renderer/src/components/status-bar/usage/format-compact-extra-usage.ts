import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatCurrencyAmount } from '../../../../../shared/agent-usage/display/currency-format'
import {
  formatCreditCount,
  roundCreditCount
} from '../../../../../shared/agent-usage/display/credit-count-format'
import { formatPrepaidBalanceSummary } from '../../../../../shared/agent-usage/display/prepaid-balance-format'
import { isSpendWithoutLimit } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { getIntlLocale } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

/** A provider's extra-usage balance as a short chip label, e.g. "40 credits"; blank when off. */
export function formatCompactExtraUsage(
  balance: ProviderRateLimits['extraUsage'],
  t: Translate
): string {
  if (!balance?.enabled) {
    return ''
  }
  if (balance.unit === 'credits') {
    if (balance.unlimited) {
      return t('auto.components.status.bar.StatusBar.4025a6f62f', 'Unlimited')
    }
    const count = roundCreditCount(balance.balance)
    return t('auto.components.status.bar.StatusBar.a95969101f', '{{value0}} credits', {
      count,
      defaultValue_one: '{{value0}} credit',
      value0: formatCreditCount(count, getIntlLocale())
    })
  }
  if (isSpendWithoutLimit(balance)) {
    return t('auto.components.automations.usage.spent', '{{spend}} spent', {
      spend: formatCurrencyAmount(balance.spent, balance.currencyCode, getIntlLocale())
    })
  }
  return balance.balance === null
    ? ''
    : t('auto.components.status.bar.StatusBar.4fba7dc1e7', '{{value0}} bal', {
        value0: formatCurrencyAmount(balance.balance, balance.currencyCode, getIntlLocale())
      })
}

/** The balance a chip with no usage window shows (e.g. OpenCode Zen); the chip text and its title both use it. */
export function formatBalanceOnlyLabel(p: ProviderRateLimits, t: Translate): string {
  return p.prepaidBalance
    ? formatPrepaidBalanceSummary(p.prepaidBalance, getIntlLocale())
    : formatCompactExtraUsage(p.extraUsage, t)
}
