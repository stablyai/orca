import { describe, expect, it } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitState
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { formatUsageReport } from './usage-format'
import { buildUsageReport } from './usage-report'

const NOW = Date.parse('2026-12-21T12:00:00Z')
const HOUR = 3_600_000

function session(usedPercent: number, resetsAt: number | null, windowMinutes = 300) {
  return { usedPercent, windowMinutes, resetsAt, resetDescription: null }
}

function limits(
  provider: ProviderRateLimits['provider'],
  overrides: Partial<ProviderRateLimits> = {}
): ProviderRateLimits {
  return {
    provider,
    session: session(22, NOW + 2 * HOUR),
    weekly: session(19, NOW + 125 * HOUR, 10_080),
    updatedAt: NOW - 60_000,
    error: null,
    status: 'ok',
    ...overrides
  }
}

function report(readings: Partial<RateLimitState>) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the report reads only provider readings.
  return buildUsageReport(readings as RateLimitState, NOW)
}

describe('orca usage report', () => {
  it('reports set-up providers in Usage view order with reset times and pace', () => {
    const notSetUp = limits('kimi', { session: null, weekly: null, status: 'unavailable' })
    const { providers } = report({
      cursor: limits('cursor'),
      kimi: notSetUp,
      codex: limits('codex')
    })
    expect(providers.map((entry) => entry.provider)).toEqual(['codex', 'cursor'])
    expect(providers[0]).toEqual({
      provider: 'codex',
      name: 'Codex',
      status: 'ok',
      updatedAt: '2026-12-21T11:59:00.000Z',
      error: null,
      windows: [
        {
          kind: 'session',
          windowMinutes: 300,
          remainingPercent: 78,
          resetsAt: '2026-12-21T14:00:00.000Z',
          expectedRemainingPercent: 40,
          pace: 'under_pace'
        },
        {
          kind: 'weekly',
          windowMinutes: 10_080,
          remainingPercent: 81,
          resetsAt: '2026-12-26T17:00:00.000Z',
          expectedRemainingPercent: 74.4,
          pace: 'under_pace'
        }
      ]
    })
  })

  it.each([
    ['exactly 5 points ahead', session(55, NOW + 2 * HOUR), 40, 'on_pace'],
    ['exactly 5 points behind', session(65, NOW + 2 * HOUR), 40, 'on_pace'],
    ['further behind', session(66, NOW + 2 * HOUR), 40, 'over_pace'],
    ['a window that has not started', session(0, NOW + 9 * HOUR), 100, 'on_pace'],
    ['a reset that has passed', session(97, NOW - HOUR), null, null],
    ['no reset time', session(10, null), null, null],
    ['no window length', session(10, NOW + HOUR, 0), null, null]
  ])('sets the pace for %s', (_case, window, expectedRemainingPercent, pace) => {
    const { providers } = report({ claude: limits('claude', { session: window }) })
    expect(providers[0]?.windows[0]).toMatchObject({ expectedRemainingPercent, pace })
  })

  it('prints each window, and why a reading is missing or old', () => {
    const text = formatUsageReport(
      report({
        claude: limits('claude', {
          session: null,
          weekly: null,
          status: 'error',
          error: 'Sign in again'
        }),
        codex: limits('codex', { status: 'error', error: 'Network error' }),
        deepseek: limits('deepseek', { session: null, weekly: null })
      })
    )
    expect(text).toBe(
      [
        'Claude  updated 1m ago',
        '  No usage reading: Sign in again',
        '',
        'Codex  updated 1m ago',
        '  5h   78% left  resets in 2h  under pace',
        '  7d   81% left  resets in 5d 5h  under pace',
        '  Latest refresh failed: Network error',
        '',
        'DeepSeek  updated 1m ago',
        '  No percentage usage windows.'
      ].join('\n')
    )
    expect(formatUsageReport(report({}))).toBe('No usage readings on this Orca host.')
  })
})
