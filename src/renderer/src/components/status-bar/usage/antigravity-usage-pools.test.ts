import { describe, expect, it } from 'vitest'
import { translate } from '@/i18n/i18n'
import type {
  ProviderRateLimits,
  RateLimitBucket
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { buildUsageFormatValues, getUsageFormatResetTimestamps } from './usage-format-template'
import {
  getTopScopedSection,
  getUrgentScopedSection,
  getUsageHeadlineSection
} from './usage-headline-sections'

const NOW = Date.UTC(2026, 11, 6, 12, 0, 0)
const GEMINI_WEEKLY_RESET = Date.parse('2026-12-10T15:00:00Z')
const GEMINI_5H_RESET = Date.parse('2026-12-06T14:00:00Z')
const CLAUDE_WEEKLY_RESET = Date.parse('2026-12-09T15:00:00Z')

function bucket(
  fields: Pick<RateLimitBucket, 'group' | 'usedPercent' | 'resetsAt'> & {
    id?: string
    windowMinutes?: number
  }
): RateLimitBucket {
  return {
    name: fields.group ?? '',
    windowMinutes: 10_080,
    resetDescription: null,
    ...fields
  }
}

function agySnapshot(buckets: RateLimitBucket[], weeklyUsed = 100): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: {
      usedPercent: weeklyUsed,
      windowMinutes: 10_080,
      resetsAt: CLAUDE_WEEKLY_RESET,
      resetDescription: null
    },
    buckets,
    updatedAt: NOW,
    error: null,
    status: 'ok'
  }
}

describe('Antigravity usage pool summaries', () => {
  it('prefers Gemini over exhausted 3P for headlines and template values even with a stale mixed rollup', () => {
    const limits = agySnapshot([
      bucket({
        id: 'gemini-weekly',
        group: 'Gemini Models',
        usedPercent: 74,
        resetsAt: GEMINI_WEEKLY_RESET
      }),
      bucket({
        id: 'gemini-5h',
        group: 'Gemini Models',
        usedPercent: 24,
        windowMinutes: 300,
        resetsAt: GEMINI_5H_RESET
      }),
      bucket({
        id: '3p-weekly',
        group: 'Claude and GPT models',
        usedPercent: 100,
        resetsAt: CLAUDE_WEEKLY_RESET
      })
    ])

    expect(getUsageHeadlineSection(limits, undefined, 'all')?.window.usedPercent).toBe(74)
    expect(getUrgentScopedSection(limits)?.window.usedPercent).toBe(100)

    const remaining = buildUsageFormatValues(limits, {
      display: 'remaining',
      now: NOW,
      t: translate
    })
    expect(remaining['5h']).toBe('76%')
    expect(remaining['7d']).toBe('26%')
    expect(getUsageFormatResetTimestamps(limits)).toEqual([
      GEMINI_5H_RESET,
      GEMINI_WEEKLY_RESET,
      undefined,
      undefined
    ])
  })

  it('classifies legacy id-less buckets by group name and falls back to 3P-only accounts', () => {
    const idless = agySnapshot([
      bucket({ group: 'Gemini models', usedPercent: 24, resetsAt: GEMINI_WEEKLY_RESET }),
      bucket({ group: 'Claude/GPT models', usedPercent: 100, resetsAt: CLAUDE_WEEKLY_RESET })
    ])
    expect(getUsageHeadlineSection(idless)?.window.usedPercent).toBe(24)
    expect(getUrgentScopedSection(idless)?.window.usedPercent).toBe(100)

    const onlyThirdParty = agySnapshot(
      [
        bucket({
          id: '3p-weekly',
          group: 'Claude and GPT models',
          usedPercent: 60,
          resetsAt: CLAUDE_WEEKLY_RESET
        })
      ],
      60
    )
    expect(getUsageHeadlineSection(onlyThirdParty)?.window.usedPercent).toBe(60)
    expect(getTopScopedSection(onlyThirdParty)).toBeNull()
  })
})
