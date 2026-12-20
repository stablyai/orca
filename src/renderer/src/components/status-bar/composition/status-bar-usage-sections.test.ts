import { expect, it } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getStatusBarUsageSections } from './status-bar-usage-sections'

const NOW = 1_700_000_000_000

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

const windowOf = (usedPercent: number, windowMinutes: number) => ({
  usedPercent,
  windowMinutes,
  resetsAt: null,
  resetDescription: null
})

const codexDual: ProviderRateLimits = {
  provider: 'codex',
  status: 'ok',
  session: windowOf(20, 300),
  weekly: windowOf(65, 10_080),
  monthly: null,
  updatedAt: 1,
  error: null
}

it('keeps the single tightest headline in Compact by default (#72032)', () => {
  expect(
    getStatusBarUsageSections(codexDual, 'compact').map((s) => [
      s.key,
      s.label,
      s.window.usedPercent
    ])
  ).toEqual([['headline', '', 65]])
})

it('shows both stacked quotas labeled in Compact when opted in (#72032)', () => {
  expect(
    getStatusBarUsageSections(codexDual, 'compact', undefined, NOW, true, true).map((s) => [
      s.key,
      s.label,
      s.labelFirst,
      s.window.usedPercent
    ])
  ).toEqual([
    ['session', '5h', true, 20],
    ['weekly', 'wk', true, 65]
  ])
})

it('keeps the session-only and weekly-only Compact fallbacks when opted in (#72032)', () => {
  const sessionOnly: ProviderRateLimits = { ...codexDual, weekly: null }
  const weeklyOnly: ProviderRateLimits = { ...codexDual, session: null }
  expect(
    getStatusBarUsageSections(sessionOnly, 'compact', undefined, NOW, true, true).map((s) => [
      s.key,
      s.window.usedPercent
    ])
  ).toEqual([['headline', 20]])
  expect(
    getStatusBarUsageSections(weeklyOnly, 'compact', undefined, NOW, true, true).map((s) => [
      s.key,
      s.window.usedPercent
    ])
  ).toEqual([['headline', 65]])
})

it('keeps a monthly headline single in Compact even when opted in (#72032)', () => {
  const monthlyTightest: ProviderRateLimits = {
    ...codexDual,
    monthly: windowOf(90, 43_200)
  }
  expect(
    getStatusBarUsageSections(monthlyTightest, 'compact', undefined, NOW, true, true).map((s) => [
      s.key,
      s.window.usedPercent
    ])
  ).toEqual([['headline', 90]])
})

it('leaves Detailed sections unchanged when opted in (#72032)', () => {
  const expected = [
    ['session', '5h'],
    ['weekly', 'wk']
  ]
  expect(getStatusBarUsageSections(codexDual, 'verbose').map((s) => [s.key, s.label])).toEqual(
    expected
  )
  expect(
    getStatusBarUsageSections(codexDual, 'verbose', undefined, NOW, true, true).map((s) => [
      s.key,
      s.label
    ])
  ).toEqual(expected)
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
