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

it('shows Claude 5h and weekly in Compact, but only the spent weekly once it blocks (#19630)', () => {
  const win = (usedPercent: number, windowMinutes: number, resetsAt: number) => ({
    usedPercent,
    windowMinutes,
    resetsAt,
    resetDescription: null
  })
  const now = 1_000_000
  const at = now + 60_000
  const usage = (session: number, weekly: number): ProviderRateLimits => ({
    provider: 'claude',
    status: 'ok',
    session: win(session, 300, at),
    weekly: win(weekly, 10_080, at + 86_400_000),
    updatedAt: 1,
    error: null
  })
  const shown = (u: ProviderRateLimits): [string, number][] =>
    getStatusBarUsageSections(u, 'compact', undefined, now).map((s) => [
      s.label,
      s.window.usedPercent
    ])
  expect(shown(usage(20, 80))).toEqual([
    ['5h', 20],
    ['wk', 80]
  ])
  expect(shown(usage(0, 100))).toEqual([['wk', 100]])
})

it('wakes the Compact Claude clock at the spent window reset so the 5h reading returns (#71694)', () => {
  const win = (usedPercent: number, windowMinutes: number, resetsAt: number) => ({
    usedPercent,
    windowMinutes,
    resetsAt,
    resetDescription: null
  })
  const usage = (weekly: number): ProviderRateLimits => ({
    provider: 'claude',
    status: 'ok',
    session: win(20, 300, 5_000),
    weekly: win(weekly, 10_080, 9_000),
    updatedAt: 1,
    error: null
  })
  expect(getStatusBarCountdownResetTimestamps(usage(100), 'compact')).toEqual([9_000])
  expect(getStatusBarCountdownResetTimestamps(usage(80), 'compact')).toEqual([])
})
