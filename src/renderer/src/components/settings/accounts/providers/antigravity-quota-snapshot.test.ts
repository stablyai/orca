import { describe, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import type {
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow
} from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  antigravityQuotaHighlights,
  antigravityQuotaResetPassed,
  antigravityQuotaResetStatus,
  antigravityQuotaWindows
} from './antigravity-quota-snapshot'

const NOW = Date.UTC(2026, 11, 20, 12, 0, 0)
const HOUR = 60 * 60_000
const DAY = 24 * HOUR

function win(usedPercent: number, resetsAt: number | null, windowMinutes = 300): RateLimitWindow {
  return { usedPercent, windowMinutes, resetsAt, resetDescription: null }
}

function bucket(
  id: string,
  group: string,
  usedPercent: number,
  resetsAt: number | null,
  windowMinutes: number
): RateLimitBucket {
  return { id, name: group, group, usedPercent, windowMinutes, resetsAt, resetDescription: null }
}

function limits(overrides: Partial<ProviderRateLimits> = {}): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: null,
    updatedAt: NOW - 10 * HOUR,
    error: null,
    status: 'ok',
    ...overrides
  }
}

describe('antigravityQuotaWindows', () => {
  it('lists all four cached pools/windows in 5h-then-weekly order', () => {
    const snapshot = limits({
      buckets: [
        bucket('gemini-weekly', 'Gemini Models', 99, NOW + 5 * DAY, 10_080),
        bucket('gemini-5h', 'Gemini Models', 24, NOW + 2 * HOUR, 300),
        bucket('3p-5h', 'Claude and GPT models', 78, NOW + HOUR, 300),
        bucket('3p-weekly', 'Claude and GPT models', 33, NOW + 4 * DAY, 10_080)
      ]
    })
    const windows = antigravityQuotaWindows(snapshot, translate)
    expect(windows.map(({ label, period }) => [label, period])).toEqual([
      ['Gemini · 5h', '5h'],
      ['Gemini · Weekly', 'weekly'],
      ['Claude/GPT · 5h', '5h'],
      ['Claude/GPT · Weekly', 'weekly']
    ])
    expect(windows.map(({ window }) => window.usedPercent)).toEqual([24, 99, 78, 33])
    expect(antigravityQuotaHighlights(windows).map(({ label }) => label)).toEqual([
      'Claude/GPT · 5h',
      'Gemini · Weekly'
    ])
  })

  it('falls back to session/weekly rollups when agy reported no buckets', () => {
    const snapshot = limits({
      session: win(42, NOW + HOUR),
      weekly: win(17, NOW + 3 * DAY, 10_080)
    })
    const windows = antigravityQuotaWindows(snapshot, translate)
    expect(windows.map(({ label, period, window }) => [label, period, window.usedPercent])).toEqual(
      [
        ['5h', '5h', 42],
        ['Weekly', 'weekly', 17]
      ]
    )
    expect(antigravityQuotaHighlights(windows).map(({ label }) => label)).toEqual(['5h', 'Weekly'])
  })

  it('returns no windows for a missing snapshot or one without usable percentage windows', () => {
    expect(antigravityQuotaWindows(null, translate)).toEqual([])
    expect(antigravityQuotaWindows(limits(), translate)).toEqual([])
  })
})

describe('antigravityQuotaResetStatus', () => {
  it('separates future, passed and unreported resets', () => {
    expect(antigravityQuotaResetStatus(win(12, NOW + HOUR), NOW)).toBe('pending')
    expect(antigravityQuotaResetStatus(win(12, NOW - HOUR), NOW)).toBe('passed')
    expect(antigravityQuotaResetStatus(win(12, null), NOW)).toBe('unknown')
    expect(antigravityQuotaResetStatus(win(12, Number.NaN), NOW)).toBe('unknown')
  })
})

describe('antigravityQuotaResetPassed', () => {
  it('warns only when a used window passed its reset, so an inactive snapshot reads as stale', () => {
    const windows = antigravityQuotaWindows(
      limits({
        buckets: [
          bucket('gemini-5h', 'Gemini Models', 64, NOW - 2 * DAY, 300),
          bucket('gemini-weekly', 'Gemini Models', 20, NOW - 2 * DAY, 10_080),
          bucket('3p-5h', 'Claude and GPT models', 0, NOW - 2 * DAY, 300)
        ]
      }),
      translate
    )
    expect(antigravityQuotaResetPassed(windows, NOW)).toBe(true)
    expect(
      antigravityQuotaResetPassed(
        antigravityQuotaWindows(
          limits({
            buckets: [
              bucket('gemini-5h', 'Gemini Models', 64, NOW + HOUR, 300),
              bucket('3p-weekly', 'Claude and GPT models', 12, null, 10_080)
            ]
          }),
          translate
        ),
        NOW
      )
    ).toBe(false)
    expect(antigravityQuotaResetPassed([], NOW)).toBe(false)
  })
})
