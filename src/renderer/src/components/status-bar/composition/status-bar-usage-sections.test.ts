import { describe, expect, it } from 'vitest'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { getPinnedUsageSection, getStatusBarUsageSections } from './status-bar-usage-sections'
import { formatUsageChipTitle } from '../usage/usage-chip-title'
import { translate } from '@/i18n/i18n'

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
    expect(pinnedCompact.map((s) => [s.window.usedPercent, s.label, s.windowLabel])).toEqual([
      [20, '5h', '5h']
    ])
    const pinnedWeeklyCompact = getStatusBarUsageSections(
      claude,
      'compact',
      undefined,
      undefined,
      true,
      'weekly'
    )[0]
    expect(pinnedWeeklyCompact?.windowLabel).toBe('wk')
    expect(formatUsageChipTitle(claude, pinnedWeeklyCompact, 'used', translate)).toBe(
      'Claude wk 80% used'
    )
  })

  it('shows reset countdown in the verbose footer pin without duplicating it in roster rows', () => {
    const now = 1_700_000_000_000
    const resetsAt = now + 3 * 60 * 60 * 1000 + 25 * 60 * 1000
    const withReset: ProviderRateLimits = {
      ...claude,
      weekly: { ...claude.weekly!, resetsAt }
    }
    const t = (_key: string, fallback: string): string => fallback

    const footerVerbose = getStatusBarUsageSections(withReset, 'verbose', t, now, true, 'weekly')
    expect(footerVerbose.map((s) => [s.window.usedPercent, s.label])).toEqual([[80, '3h 25m']])

    // Roster rows render their own reset label next to the pinned label, so no clock here.
    expect(getPinnedUsageSection(withReset, 'weekly', t)?.label).toBe('wk')
    expect(getPinnedUsageSection(withReset, 'weekly', t, 'verbose')?.label).toBe('wk')
    expect(getStatusBarUsageSections(withReset, 'compact', t, now, true, 'weekly')[0]?.label).toBe(
      'wk'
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

  it('keeps the pool name in Auto grouped-pool chip tooltips and window short name on fixed windows', () => {
    const antigravity: ProviderRateLimits = {
      provider: 'antigravity',
      status: 'ok',
      session: null,
      weekly: null,
      monthly: null,
      buckets: [
        {
          name: 'Gemini models',
          group: 'Gemini models',
          usedPercent: 64,
          windowMinutes: 10_080,
          resetsAt: null,
          resetDescription: null
        },
        {
          name: 'Gemini models',
          group: 'Gemini models',
          usedPercent: 30,
          windowMinutes: 300,
          resetsAt: null,
          resetDescription: null
        }
      ],
      updatedAt: 1,
      error: null
    }
    const autoPoolHeadline = getStatusBarUsageSections(antigravity, 'compact')[0]
    expect(autoPoolHeadline?.windowLabel).toBe('wk')
    expect(formatUsageChipTitle(antigravity, autoPoolHeadline, 'used', translate)).toBe(
      'Antigravity Gemini wk 64% used'
    )

    const autoWeeklyCompact = getStatusBarUsageSections(
      claude,
      'compact',
      undefined,
      undefined,
      true,
      'auto'
    )[0]
    expect(formatUsageChipTitle(claude, autoWeeklyCompact, 'used', translate)).toBe(
      'Claude wk 80% used'
    )
  })
})
