import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { formatCompactResetDuration } from '../usage/rate-limit-window-localized-label'
import { getPinnedUsageSection, getStatusBarUsageSections } from './status-bar-usage-sections'

const bucket = (name: string, usedPercent: number) => ({
  name,
  usedPercent,
  windowMinutes: 0,
  resetsAt: null,
  resetDescription: null
})

it('shows a Copilot Free chat headline in Detailed mode when there is no AIC bucket (#56769)', () => {
  const free: ProviderRateLimits = {
    provider: 'copilot',
    status: 'ok',
    session: null,
    weekly: null,
    monthly: null,
    buckets: [bucket('Chat', 10), bucket('Completions', 2)],
    updatedAt: 1,
    error: null
  }
  expect(
    getStatusBarUsageSections(free, 'verbose').map((s) => [s.label, s.window.usedPercent])
  ).toEqual([['Chat', 10]])
})

it('keeps the shared fixed-window label when a verbose reset timestamp is invalid', () => {
  const usage: ProviderRateLimits = {
    provider: 'claude',
    status: 'ok',
    session: null,
    weekly: { ...bucket('Weekly', 10), windowMinutes: 10_080, resetsAt: Infinity },
    updatedAt: 1,
    error: null
  }
  const frenchWeek = (_key: string, fallback: string): string =>
    fallback === 'wk' ? 'sem.' : fallback
  expect(getStatusBarUsageSections(usage, 'verbose', frenchWeek)[0]?.label).toBe('wk')
})

describe('getStatusBarUsageSections window pins', () => {
  const claude: ProviderRateLimits = {
    provider: 'claude',
    status: 'ok',
    session: { usedPercent: 20, windowMinutes: 300, resetsAt: null, resetDescription: null },
    weekly: { usedPercent: 80, windowMinutes: 10_080, resetsAt: null, resetDescription: null },
    fableWeekly: null,
    monthly: null,
    updatedAt: 1,
    error: null
  }

  it('keeps auto output identical and pins a specific window in both modes', () => {
    expect(
      getStatusBarUsageSections(claude, 'verbose', undefined, undefined, true, 'auto')
    ).toEqual(getStatusBarUsageSections(claude, 'verbose'))
    const pinnedVerbose = getStatusBarUsageSections(
      claude,
      'verbose',
      undefined,
      undefined,
      true,
      'weekly'
    )
    expect(pinnedVerbose.map((s) => [s.window.usedPercent, s.label])).toEqual([[80, 'wk']])
    const pinnedCompact = getStatusBarUsageSections(
      claude,
      'compact',
      undefined,
      undefined,
      true,
      'session'
    )
    expect(pinnedCompact.map((s) => [s.window.usedPercent, s.label])).toEqual([[20, '']])
  })

  it('shows reset countdown in the verbose footer pin without duplicating it in roster rows', () => {
    const now = 1_700_000_000_000
    const resetsAt = now + 3 * 60 * 60 * 1000 + 25 * 60 * 1000
    const withReset: ProviderRateLimits = {
      ...claude,
      weekly: { ...claude.weekly!, resetsAt }
    }
    const t = (_key: string, fallback: string): string => fallback
    const expectedCountdown = formatCompactResetDuration(resetsAt - now, t)

    const footerVerbose = getStatusBarUsageSections(withReset, 'verbose', t, now, true, 'weekly')
    expect(footerVerbose.map((s) => [s.window.usedPercent, s.label])).toEqual([
      [80, expectedCountdown]
    ])
    expect(expectedCountdown).not.toBe('wk')

    // Roster rows render their own reset label next to the pinned label, so no clock here.
    expect(getPinnedUsageSection(withReset, 'weekly', t)?.label).toBe('wk')
    expect(getPinnedUsageSection(withReset, 'weekly', t, 'verbose')?.label).toBe('wk')
    expect(getStatusBarUsageSections(withReset, 'compact', t, now, true, 'weekly')[0]?.label).toBe(
      ''
    )
  })

  it('falls back to built-in sections when the pinned window or pool is absent', () => {
    const monthlyPinMissing = getStatusBarUsageSections(
      claude,
      'verbose',
      undefined,
      undefined,
      true,
      'monthly'
    )
    expect(monthlyPinMissing.map((s) => s.window.usedPercent)).toEqual([20, 80])
    const bucketPinMissing = getStatusBarUsageSections(
      claude,
      'verbose',
      undefined,
      undefined,
      true,
      'bucket:no-such-model'
    )
    expect(bucketPinMissing.map((s) => s.window.usedPercent)).toEqual([20, 80])
  })
})
