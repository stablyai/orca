import { describe, expect, it } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitBucket,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  getTightestUsageResetAt,
  getTightestUsageSection,
  getUsageHeadlineSection
} from './usage-headline-sections'

const NOW = Date.UTC(2026, 11, 8, 12, 0, 0)
const HOUR = 60 * 60_000
const DAY = 24 * HOUR

function win(usedPercent: number, resetsAt: number | null, windowMinutes = 300): RateLimitWindow {
  return {
    usedPercent,
    windowMinutes,
    resetsAt,
    resetDescription: null
  }
}

function bucket(
  fields: Pick<RateLimitBucket, 'id' | 'group' | 'usedPercent' | 'resetsAt'> & {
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

it('selects a primary five-hour quota without substituting a tighter secondary pool', () => {
  const limits: ProviderRateLimits = {
    provider: 'antigravity',
    session: null,
    weekly: null,
    buckets: [
      bucket({ group: 'Gemini', usedPercent: 2, windowMinutes: 300, resetsAt: NOW + HOUR }),
      bucket({ group: 'Gemini', usedPercent: 56, resetsAt: NOW + DAY }),
      bucket({ group: 'Claude', usedPercent: 95, windowMinutes: 300, resetsAt: NOW + HOUR })
    ],
    updatedAt: NOW,
    error: null,
    status: 'ok'
  }
  expect(getUsageHeadlineSection(limits, undefined, 'all', '5h')?.window.usedPercent).toBe(2)
})

describe('getTightestUsageResetAt', () => {
  it('returns the tightest primary window reset when under 100%', () => {
    const limits: ProviderRateLimits = {
      provider: 'claude',
      session: win(64, NOW + 2 * HOUR, 300),
      weekly: win(38, NOW + 4 * DAY, 10_080),
      updatedAt: NOW,
      error: null,
      status: 'ok'
    }
    const headline = getTightestUsageSection(limits)
    expect(headline).not.toBeNull()
    expect(getTightestUsageResetAt(limits, headline!)).toBe(NOW + 2 * HOUR)
  })

  it('picks the latest reset among all 100% primary windows and ignores scoped windows', () => {
    const limits: ProviderRateLimits = {
      provider: 'antigravity',
      session: null,
      weekly: null,
      buckets: [
        bucket({
          id: 'gemini-5h',
          group: 'Gemini Models',
          usedPercent: 100,
          windowMinutes: 300,
          resetsAt: NOW + 2 * HOUR
        }),
        bucket({
          id: 'gemini-weekly',
          group: 'Gemini Models',
          usedPercent: 100,
          resetsAt: NOW + DAY + 4 * HOUR
        }),
        bucket({
          id: '3p-weekly',
          group: 'Claude and GPT models',
          usedPercent: 100,
          resetsAt: NOW + 6 * DAY
        })
      ],
      updatedAt: NOW,
      error: null,
      status: 'ok'
    }
    const headline = getTightestUsageSection(limits)
    expect(headline).not.toBeNull()
    expect(getTightestUsageResetAt(limits, headline!)).toBe(NOW + DAY + 4 * HOUR)
  })

  it('falls back to a valid reset on another 100% primary window and preserves passed resets', () => {
    const passed = NOW - HOUR
    const limits: ProviderRateLimits = {
      provider: 'codex',
      session: win(100, null, 300),
      weekly: win(100, passed, 10_080),
      updatedAt: NOW,
      error: null,
      status: 'ok'
    }
    const headline = getTightestUsageSection(limits)
    expect(headline).not.toBeNull()
    expect(getTightestUsageResetAt(limits, headline!)).toBe(passed)
  })
})
