import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  getStatusBarCountdownResetTimestamps,
  getStatusBarUsageSections
} from './status-bar-usage-sections'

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

it('keeps the longer spent window when two stacked windows share the same reset timestamp', () => {
  const resetsAt = 3 * 3_600_000
  const claudeTied: ProviderRateLimits = {
    provider: 'claude',
    status: 'ok',
    session: { usedPercent: 100, windowMinutes: 300, resetsAt, resetDescription: null },
    weekly: { usedPercent: 100, windowMinutes: 10_080, resetsAt, resetDescription: null },
    monthly: null,
    updatedAt: 1,
    error: null
  }
  expect(
    getStatusBarUsageSections(claudeTied, 'verbose', undefined, 0).map((s) => s.key)
  ).toEqual(['weekly'])

  const monthlyTied: ProviderRateLimits = {
    provider: 'opencode-go',
    status: 'ok',
    session: { usedPercent: 100, windowMinutes: 300, resetsAt, resetDescription: null },
    weekly: null,
    monthly: { usedPercent: 100, windowMinutes: 43_200, resetsAt, resetDescription: null },
    updatedAt: 1,
    error: null
  }
  expect(
    getStatusBarUsageSections(monthlyTied, 'verbose', undefined, 0).map((s) => s.key)
  ).toEqual(['monthly'])
  expect(getStatusBarCountdownResetTimestamps(monthlyTied, 'verbose')).toEqual([
    resetsAt,
    undefined,
    resetsAt
  ])

  const agyTied: ProviderRateLimits = {
    provider: 'antigravity',
    status: 'ok',
    session: null,
    weekly: null,
    monthly: null,
    buckets: [
      {
        name: 'Claude 5h',
        group: 'Claude and GPT',
        usedPercent: 100,
        windowMinutes: 300,
        resetsAt,
        resetDescription: null
      },
      {
        name: 'Claude 7d',
        group: 'Claude and GPT',
        usedPercent: 100,
        windowMinutes: 10_080,
        resetsAt,
        resetDescription: null
      }
    ],
    updatedAt: 1,
    error: null
  }
  expect(getStatusBarUsageSections(agyTied, 'verbose', undefined, 0).map((s) => s.key)).toEqual([
    'Claude 7d'
  ])
})
