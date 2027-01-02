import { describe, expect, it } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  buildAccountUsageDisplay,
  formatAccountHoverTitle,
  getAccountUsageListLayout
} from './account-usage-list-presentation'

const NOW = 1_700_000_000_000
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

function windowOf(
  usedPercent: number,
  windowMinutes: number,
  resetsAt: number | null = NOW + HOUR
): RateLimitWindow {
  return {
    usedPercent,
    windowMinutes,
    resetsAt,
    resetDescription: null
  }
}

function bucketOf(
  name: string,
  group: string,
  usedPercent: number,
  windowMinutes: number,
  resetsAt: number | null = NOW + HOUR
): RateLimitBucket {
  return {
    name,
    group,
    usedPercent,
    windowMinutes,
    resetsAt,
    resetDescription: null
  }
}

function baseLimits(
  provider: ProviderRateLimits['provider'],
  overrides: Partial<ProviderRateLimits> = {}
): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: NOW - 60_000,
    error: null,
    status: 'ok',
    ...overrides
  }
}

describe('buildAccountUsageDisplay (Codex)', () => {
  it('exposes exact percentages for both 5-hour and weekly bars in Remaining and Used modes', () => {
    const codex = baseLimits('codex', {
      session: windowOf(4, 300, NOW + 2 * HOUR),
      weekly: windowOf(38, 10_080, NOW + 5 * DAY)
    })

    const remaining = buildAccountUsageDisplay({
      limits: codex,
      display: 'remaining',
      fullWhenSpent: true,
      t: translate
    })
    expect(remaining.rows.map((row) => ({ name: row.name, pct: row.percentageText }))).toEqual([
      { name: '5h', pct: '96%' },
      { name: 'Weekly', pct: '62%' }
    ])

    const used = buildAccountUsageDisplay({
      limits: codex,
      display: 'used',
      fullWhenSpent: true,
      t: translate
    })
    expect(used.rows.map((row) => ({ name: row.name, pct: row.percentageText }))).toEqual([
      { name: '5h', pct: '4%' },
      { name: 'Weekly', pct: '38%' }
    ])
  })

  it.each([
    [0, '0%', '100%'],
    [3.6, '4%', '96%'],
    [20.5, '21%', '79%'],
    [100, '100%', '0%'],
    [-5, '0%', '100%'],
    [125, '100%', '0%'],
    [Number.NaN, '—', '—']
  ])(
    'rounds, clamps, and handles non-finite Codex percentages (%s -> %s used, %s remaining)',
    (usedPercent, expectedUsed, expectedRemaining) => {
      const codex = baseLimits('codex', { session: windowOf(usedPercent, 300) })

      expect(
        buildAccountUsageDisplay({
          limits: codex,
          display: 'used',
          fullWhenSpent: false,
          t: translate
        }).rows[0]?.percentageText
      ).toBe(expectedUsed)

      expect(
        buildAccountUsageDisplay({
          limits: codex,
          display: 'remaining',
          fullWhenSpent: false,
          t: translate
        }).rows[0]?.percentageText
      ).toBe(expectedRemaining)
    }
  )

  it('omits missing or unavailable Codex windows and preserves blocked weekly reset metadata', () => {
    const empty = buildAccountUsageDisplay({
      limits: baseLimits('codex', { status: 'unavailable' }),
      display: 'remaining',
      fullWhenSpent: true,
      t: translate
    })
    expect(empty.rows).toEqual([])

    const weeklyOnly = buildAccountUsageDisplay({
      limits: baseLimits('codex', { weekly: windowOf(64, 10_080) }),
      display: 'remaining',
      fullWhenSpent: true,
      t: translate
    })
    expect(weeklyOnly.rows.map((row) => [row.name, row.percentageText])).toEqual([
      ['Weekly', '36%']
    ])

    const weeklyReset = NOW + 3 * DAY
    const blockedCodex = baseLimits('codex', {
      session: windowOf(12, 300, NOW + HOUR),
      weekly: windowOf(100, 10_080, weeklyReset)
    })
    const blocked = buildAccountUsageDisplay({
      limits: blockedCodex,
      display: 'remaining',
      fullWhenSpent: true,
      t: translate
    })
    expect(blocked.rows).toMatchObject([
      { name: '5h', percentageText: '88%', resetAt: weeklyReset, dimmed: true },
      { name: 'Weekly', percentageText: '0%', resetAt: weeklyReset, dimmed: false }
    ])
    expect(blocked.rows[0]?.blocker).toBe(blockedCodex.weekly)
  })
})

describe('buildAccountUsageDisplay (Antigravity)', () => {
  it('exposes exact percentages for every displayed Antigravity quota bar in Remaining and Used modes', () => {
    const antigravity = baseLimits('antigravity', {
      buckets: [
        bucketOf('Gemini models', 'Gemini models', 24, 300, NOW + 2 * HOUR),
        bucketOf('Gemini models', 'Gemini models', 60, 10_080, NOW + 5 * DAY),
        bucketOf('Claude/GPT models', 'Claude/GPT models', 12, 10_080, NOW + 5 * DAY)
      ]
    })

    const remaining = buildAccountUsageDisplay({
      limits: antigravity,
      display: 'remaining',
      fullWhenSpent: true,
      t: translate
    })
    expect(remaining.rows.map((row) => ({ name: row.name, pct: row.percentageText }))).toEqual([
      { name: 'Gemini 5h', pct: '76%' },
      { name: 'Gemini wk', pct: '40%' }
    ])

    const used = buildAccountUsageDisplay({
      limits: antigravity,
      display: 'used',
      fullWhenSpent: true,
      t: translate
    })
    expect(used.rows.map((row) => ({ name: row.name, pct: row.percentageText }))).toEqual([
      { name: 'Gemini 5h', pct: '24%' },
      { name: 'Gemini wk', pct: '60%' }
    ])
  })

  it('shows exact percentages for third-party-only pools, blocked pools, and empty readings', () => {
    const weeklyReset = NOW + 4 * DAY
    const claudeOnly = baseLimits('antigravity', {
      buckets: [
        bucketOf('Claude/GPT models', 'Claude/GPT models', 25, 300, NOW + 2 * HOUR),
        bucketOf('Claude/GPT models', 'Claude/GPT models', 100, 10_080, weeklyReset)
      ]
    })

    const remaining = buildAccountUsageDisplay({
      limits: claudeOnly,
      display: 'remaining',
      fullWhenSpent: true,
      t: translate
    })
    expect(remaining.rows).toMatchObject([
      { name: 'Claude/GPT 5h', percentageText: '75%', resetAt: weeklyReset, dimmed: true },
      { name: 'Claude/GPT wk', percentageText: '0%', resetAt: weeklyReset, dimmed: false }
    ])

    const used = buildAccountUsageDisplay({
      limits: claudeOnly,
      display: 'used',
      fullWhenSpent: true,
      t: translate
    })
    expect(used.rows.map((row) => [row.name, row.percentageText])).toEqual([
      ['Claude/GPT 5h', '25%'],
      ['Claude/GPT wk', '100%']
    ])

    const unavailable = buildAccountUsageDisplay({
      limits: baseLimits('antigravity', { status: 'unavailable', buckets: [] }),
      display: 'remaining',
      fullWhenSpent: true,
      t: translate
    })
    expect(unavailable.rows).toEqual([])
  })

  it('respects localized bare percentage formatting', () => {
    const frenchLikeT: Translate = (key, fallback, options) => {
      if (key === 'auto.components.status.bar.usagePercentageLabel.bare') {
        const value = typeof options === 'object' && options !== null ? options.value0 : ''
        return `${String(value)} %`
      }
      return translate(key, fallback, options)
    }
    const codex = baseLimits('codex', { session: windowOf(4, 300) })

    const result = buildAccountUsageDisplay({
      limits: codex,
      display: 'remaining',
      fullWhenSpent: false,
      t: frenchLikeT
    })
    expect(result.rows[0]?.percentageText).toBe('96 %')
  })
})

describe('single-account vs multi-account presentation rules', () => {
  it('omits the redundant inline account label for a single clean active account', () => {
    expect(
      getAccountUsageListLayout({
        rowCount: 1,
        singleActiveRow: true,
        hasRowBadgeOrAction: false
      })
    ).toEqual({
      hideInlineAccountLabel: true,
      rowLayout: 'single-account'
    })
  })

  it('keeps account labels visible when multiple accounts, badges/actions, or switchable rows exist', () => {
    expect(
      getAccountUsageListLayout({
        rowCount: 2,
        singleActiveRow: false,
        hasRowBadgeOrAction: false
      })
    ).toEqual({
      hideInlineAccountLabel: false,
      rowLayout: 'multi-account'
    })

    expect(
      getAccountUsageListLayout({
        rowCount: 1,
        singleActiveRow: true,
        hasRowBadgeOrAction: true
      })
    ).toEqual({
      hideInlineAccountLabel: false,
      rowLayout: 'multi-account'
    })

    expect(
      getAccountUsageListLayout({
        rowCount: 1,
        singleActiveRow: false,
        hasRowBadgeOrAction: false
      })
    ).toEqual({
      hideInlineAccountLabel: false,
      rowLayout: 'multi-account'
    })

    expect(
      getAccountUsageListLayout({
        rowCount: 0,
        singleActiveRow: false,
        hasRowBadgeOrAction: false
      })
    ).toEqual({
      hideInlineAccountLabel: false,
      rowLayout: 'multi-account'
    })
  })

  it('formats full-name hover tooltip metadata for truncated multi-account rows', () => {
    expect(formatAccountHoverTitle('brennan.personal@gmail.com')).toBe('brennan.personal@gmail.com')
    expect(formatAccountHoverTitle('brennan.personal@gmail.com', null)).toBe(
      'brennan.personal@gmail.com'
    )
    expect(
      formatAccountHoverTitle('very.long.engineering.account@company.example.com', 'Personal (Pro)')
    ).toBe('very.long.engineering.account@company.example.com\nPersonal (Pro)')
  })
})
