import { describe, expect, it } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitBucket
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getStatusBarUsageSections } from '../composition/status-bar-usage-sections'
import { buildUsageFormatValues, getUsageFormatResetTimestamps } from './usage-format-template'
import {
  getTightestUsageSection,
  getTopScopedSection,
  getUrgentScopedSection,
  getUsageHeadlineSection,
  providerPrimaryMaxUsed
} from './usage-headline-sections'

const NOW = Date.UTC(2026, 11, 6, 12, 0, 0)
const GEMINI_WEEKLY_RESET = Date.parse('2026-12-10T15:00:00Z')
const GEMINI_5H_RESET = Date.parse('2026-12-06T14:00:00Z')
const CLAUDE_WEEKLY_RESET = Date.parse('2026-12-09T15:00:00Z')

function agySnapshot(
  buckets: RateLimitBucket[],
  weeklyUsed = 100,
  weeklyResetsAt = CLAUDE_WEEKLY_RESET
): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: {
      usedPercent: weeklyUsed,
      windowMinutes: 10_080,
      resetsAt: weeklyResetsAt,
      resetDescription: null
    },
    buckets,
    updatedAt: NOW,
    error: null,
    status: 'ok'
  }
}

describe('Antigravity usage pool summaries', () => {
  it('selects Gemini for compact/account/status-bar/template summaries and flags exhausted Claude/GPT as scoped', () => {
    // Deliberately includes an older host's mixed 100% weekly rollup alongside buckets.
    const limits = agySnapshot([
      {
        id: 'gemini-weekly',
        name: 'Gemini Models · Weekly',
        group: 'Gemini Models',
        usedPercent: 74,
        windowMinutes: 10_080,
        resetsAt: GEMINI_WEEKLY_RESET,
        resetDescription: null
      },
      {
        id: 'gemini-5h',
        name: 'Gemini Models · 5h',
        group: 'Gemini Models',
        usedPercent: 24,
        windowMinutes: 300,
        resetsAt: GEMINI_5H_RESET,
        resetDescription: null
      },
      {
        id: '3p-weekly',
        name: 'Claude and GPT models',
        group: 'Claude and GPT models',
        usedPercent: 100,
        windowMinutes: 10_080,
        resetsAt: CLAUDE_WEEKLY_RESET,
        resetDescription: null
      }
    ])

    expect(getUsageHeadlineSection(limits)?.window.usedPercent).toBe(74)
    expect(getUsageHeadlineSection(limits, undefined, 'all')?.window.usedPercent).toBe(74)
    expect(getTightestUsageSection(limits)?.window.usedPercent).toBe(74)
    expect(providerPrimaryMaxUsed(limits)).toBe(74)
    expect(getStatusBarUsageSections(limits, 'compact')[0]?.window.usedPercent).toBe(74)
    expect(getUrgentScopedSection(limits)?.window.usedPercent).toBe(100)

    const remaining = buildUsageFormatValues(limits, { display: 'remaining', now: NOW })
    expect(remaining['5h']).toBe('76%')
    expect(remaining['7d']).toBe('26%')
    expect(getUsageFormatResetTimestamps(limits)).toEqual([
      GEMINI_5H_RESET,
      GEMINI_WEEKLY_RESET,
      undefined,
      undefined
    ])
  })

  it('handles mirror exhaustion, id-less cached buckets, and 3P-only accounts', () => {
    const geminiExhausted = agySnapshot([
      {
        id: 'gemini-weekly',
        name: 'Gemini Models',
        group: 'Gemini Models',
        usedPercent: 100,
        windowMinutes: 10_080,
        resetsAt: GEMINI_WEEKLY_RESET,
        resetDescription: null
      },
      {
        id: '3p-weekly',
        name: 'Claude and GPT models',
        group: 'Claude and GPT models',
        usedPercent: 20,
        windowMinutes: 10_080,
        resetsAt: CLAUDE_WEEKLY_RESET,
        resetDescription: null
      }
    ])
    expect(getUsageHeadlineSection(geminiExhausted)?.window.usedPercent).toBe(100)
    expect(getTopScopedSection(geminiExhausted)?.window.usedPercent).toBe(20)
    expect(getUrgentScopedSection(geminiExhausted)).toBeNull()

    const idless = agySnapshot([
      {
        name: 'Gemini models',
        group: 'Gemini models',
        usedPercent: 24,
        windowMinutes: 10_080,
        resetsAt: GEMINI_WEEKLY_RESET,
        resetDescription: null
      },
      {
        name: 'Claude/GPT models',
        group: 'Claude/GPT models',
        usedPercent: 100,
        windowMinutes: 10_080,
        resetsAt: CLAUDE_WEEKLY_RESET,
        resetDescription: null
      }
    ])
    expect(getUsageHeadlineSection(idless)?.window.usedPercent).toBe(24)
    expect(getUrgentScopedSection(idless)?.window.usedPercent).toBe(100)

    const onlyThirdParty = agySnapshot(
      [
        {
          id: '3p-weekly',
          name: 'Claude and GPT models',
          group: 'Claude and GPT models',
          usedPercent: 60,
          windowMinutes: 10_080,
          resetsAt: CLAUDE_WEEKLY_RESET,
          resetDescription: null
        }
      ],
      60
    )
    expect(getTightestUsageSection(onlyThirdParty)?.window.usedPercent).toBe(60)
    expect(getTopScopedSection(onlyThirdParty)).toBeNull()
  })
})
