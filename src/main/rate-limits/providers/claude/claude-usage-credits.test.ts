import { describe, expect, it } from 'vitest'
import { overageCarriesTurns } from '#shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { mapClaudeExtraUsage } from './claude-usage-credits'

describe('mapClaudeExtraUsage', () => {
  it('merges legacy monthly cap metrics when spend reports a positive enabled balance in the same currency', () => {
    const partial = mapClaudeExtraUsage({
      spend: {
        enabled: true,
        balance: { amount_minor: 5_000, currency: 'USD', exponent: 2 }
      },
      extra_usage: {
        is_enabled: true,
        monthly_limit: 10_000,
        used_credits: 4_500,
        currency: 'usd',
        decimal_places: 2
      }
    })
    expect(partial).toEqual({
      unit: 'currency',
      currencyCode: 'USD',
      enabled: true,
      disabledReason: null,
      balance: 50,
      spent: 45,
      spendLimit: 100,
      spentPercent: 45,
      resetsAt: null
    })
    expect(overageCarriesTurns(partial)).toBe(true)
  })

  it('prevents overageCarriesTurns when a positive balance pairs with an exhausted monthly cap', () => {
    const exhausted = mapClaudeExtraUsage({
      spend: {
        enabled: true,
        balance: { amount_minor: 5_000, currency: 'USD', exponent: 2 }
      },
      extra_usage: {
        is_enabled: true,
        monthly_limit: 10_000,
        used_credits: 10_000,
        currency: 'USD',
        decimal_places: 2
      }
    })
    expect(exhausted).toMatchObject({
      balance: 50,
      spent: 100,
      spendLimit: 100,
      spentPercent: 100
    })
    expect(overageCarriesTurns(exhausted)).toBe(false)
  })

  it('keeps balance-only spend when balance is zero, legacy extra_usage is disabled, or currencies differ', () => {
    const zeroBalance = mapClaudeExtraUsage({
      spend: {
        enabled: true,
        balance: { amount_minor: 0, currency: 'USD', exponent: 2 }
      },
      extra_usage: {
        is_enabled: true,
        monthly_limit: 10_000,
        used_credits: 4_500,
        currency: 'USD',
        decimal_places: 2
      }
    })
    expect(zeroBalance).toMatchObject({
      balance: 0,
      spent: null,
      spendLimit: null,
      spentPercent: null
    })
    expect(overageCarriesTurns(zeroBalance)).toBe(false)

    const legacyDisabled = mapClaudeExtraUsage({
      spend: {
        enabled: true,
        balance: { amount_minor: 5_000, currency: 'USD', exponent: 2 }
      },
      extra_usage: {
        is_enabled: false,
        monthly_limit: 10_000,
        used_credits: 10_000,
        currency: 'USD',
        decimal_places: 2
      }
    })
    expect(legacyDisabled).toMatchObject({
      enabled: true,
      balance: 50,
      spent: null,
      spendLimit: null,
      spentPercent: null
    })

    const currencyMismatch = mapClaudeExtraUsage({
      spend: {
        enabled: true,
        balance: { amount_minor: 5_000, currency: 'USD', exponent: 2 }
      },
      extra_usage: {
        is_enabled: true,
        monthly_limit: 10_000,
        used_credits: 4_500,
        currency: 'EUR',
        decimal_places: 2
      }
    })
    expect(currencyMismatch).toMatchObject({
      currencyCode: 'USD',
      balance: 50,
      spent: null,
      spendLimit: null,
      spentPercent: null
    })
  })
})
