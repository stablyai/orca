import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../accounts/accounts-snapshot'
import { hasPercentageUsageMeter, type HomeUsageSection } from './home-usage-cards'

describe('hasPercentageUsageMeter', () => {
  function sections(
    limits: ProviderRateLimits | null,
    { managed = true, metered = true } = {}
  ): HomeUsageSection[] {
    return [
      {
        id: managed ? 'claude' : 'other',
        updatedAt: null,
        cards: [
          {
            provider: limits?.provider ?? 'claude',
            key: 'account',
            accountId: managed ? 'account' : null,
            email: null,
            subtitle: null,
            managedProvider: managed,
            active: true,
            limits,
            fetching: false,
            updatedAt: null,
            metered
          }
        ]
      }
    ]
  }

  const window = {
    usedPercent: 0,
    windowMinutes: 300,
    resetsAt: null,
    resetDescription: null
  }
  const empty: ProviderRateLimits = {
    provider: 'claude',
    session: null,
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'ok'
  }

  it('requires a real window even when a saved managed account has placeholder meters', () => {
    expect(hasPercentageUsageMeter([])).toBe(false)
    expect(hasPercentageUsageMeter([{ id: 'claude', updatedAt: null, cards: [] }])).toBe(false)
    expect(hasPercentageUsageMeter(sections(null))).toBe(false)
    expect(hasPercentageUsageMeter(sections(empty))).toBe(false)
    expect(hasPercentageUsageMeter(sections({ ...empty, provider: 'codex' }))).toBe(false)
    expect(hasPercentageUsageMeter(sections({ ...empty, session: window }))).toBe(true)
    expect(
      hasPercentageUsageMeter(
        sections({ ...empty, provider: 'codex', weekly: { ...window, usedPercent: 100 } })
      )
    ).toBe(true)
    expect(
      hasPercentageUsageMeter(sections({ ...empty, session: window }, { metered: false }))
    ).toBe(false)
  })

  it('recognizes other providers and every rendered percentage window kind', () => {
    expect(
      hasPercentageUsageMeter(
        sections(
          { ...empty, provider: 'antigravity', buckets: [{ ...window, name: 'claude-sonnet' }] },
          { managed: false }
        )
      )
    ).toBe(true)
    expect(
      hasPercentageUsageMeter(
        sections({ ...empty, provider: 'grok', monthly: window }, { managed: false })
      )
    ).toBe(true)
    expect(hasPercentageUsageMeter(sections({ ...empty, fableWeekly: window }))).toBe(true)
    expect(
      hasPercentageUsageMeter([
        ...sections(null),
        ...sections({ ...empty, provider: 'grok', weekly: window }, { managed: false })
      ])
    ).toBe(true)
  })

  it('excludes error-only, prepaid-balance-only and spend-only readings', () => {
    const spendOnly: ProviderRateLimits = {
      ...empty,
      extraUsage: {
        unit: 'currency',
        enabled: true,
        disabledReason: null,
        balance: null,
        currencyCode: 'USD',
        spent: 42,
        spendLimit: null,
        spentPercent: null,
        resetsAt: null
      }
    }
    expect(hasPercentageUsageMeter(sections(spendOnly))).toBe(false)
    expect(hasPercentageUsageMeter(sections(spendOnly, { managed: false }))).toBe(false)
    expect(hasPercentageUsageMeter(sections({ ...spendOnly, session: window }))).toBe(true)
    expect(
      hasPercentageUsageMeter(
        sections(
          { ...empty, provider: 'grok', status: 'error', error: 'Unavailable' },
          {
            managed: false
          }
        )
      )
    ).toBe(false)
    expect(
      hasPercentageUsageMeter(
        sections(
          {
            ...empty,
            provider: 'deepseek',
            prepaidBalance: {
              available: true,
              entries: [{ currencyCode: 'USD', total: 12.5, granted: 0, toppedUp: 12.5 }]
            }
          },
          { managed: false }
        )
      )
    ).toBe(false)
  })
})
