import { expect, it } from 'vitest'
import { translate as t } from '@/i18n/i18n'
import { formatCurrencyAmount } from '../../../../../shared/agent-usage/display/currency-format'
import { formatCompactExtraUsage } from './format-compact-extra-usage'

const currency = (balance: number | null) => ({
  enabled: true,
  disabledReason: null,
  resetsAt: null,
  unit: 'currency' as const,
  balance,
  currencyCode: 'USD',
  spent: null,
  spendLimit: null,
  spentPercent: null
})

it('names a currency balance', () => {
  expect(formatCompactExtraUsage(currency(12), t)).toBe(`${formatCurrencyAmount(12, 'USD')} bal`)
})

it('an unavailable currency balance is blank', () => {
  expect(formatCompactExtraUsage(currency(null), t)).toBe('')
})

it('names a credit balance and its unlimited form', () => {
  expect(
    formatCompactExtraUsage(
      {
        enabled: true,
        disabledReason: null,
        resetsAt: null,
        unit: 'credits',
        balance: 40,
        unlimited: false
      },
      t
    )
  ).toBe('40 credits')
  expect(
    formatCompactExtraUsage(
      {
        enabled: true,
        disabledReason: null,
        resetsAt: null,
        unit: 'credits',
        balance: 0,
        unlimited: true
      },
      t
    )
  ).toBe('Unlimited')
})
