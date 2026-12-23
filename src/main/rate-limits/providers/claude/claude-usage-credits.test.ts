import { expect, it } from 'vitest'
import { mapClaudeExtraUsage, mapClaudeSpendLimitWindow } from './claude-usage-credits'

it('keeps Enterprise spend with explicit null caps without inventing a percentage', () => {
  const spend = {
    enabled: true,
    used: { amount_minor: 12345, currency: 'USD', exponent: 2 },
    limit: null,
    cap: null,
    balance: null,
    percent: 0
  }
  const data = { spend, extra_usage: { is_enabled: true, monthly_limit: null } }
  expect(mapClaudeExtraUsage(data, 'enterprise')).toEqual({
    unit: 'currency',
    currencyCode: 'USD',
    enabled: true,
    disabledReason: null,
    balance: null,
    spent: 123.45,
    spendLimit: null,
    spentPercent: null,
    resetsAt: null
  })
  expect(mapClaudeSpendLimitWindow(data)).toBeNull()
  expect(mapClaudeExtraUsage(data, 'max')).toBeNull()
  expect(mapClaudeExtraUsage({ spend: { ...spend, limit: undefined } }, 'enterprise')).toBeNull()
})
