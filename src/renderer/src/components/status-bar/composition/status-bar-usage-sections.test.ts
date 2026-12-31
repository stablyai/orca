import { expect, it } from 'vitest'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { getStatusBarUsageSections } from './status-bar-usage-sections'

function window(usedPercent: number, windowMinutes: number): RateLimitWindow {
  return { usedPercent, windowMinutes, resetsAt: null, resetDescription: null }
}

function limits(
  provider: ProviderRateLimits['provider'],
  windows: Partial<ProviderRateLimits>
): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: 1,
    error: null,
    status: 'ok',
    ...windows
  }
}

it('shows the 5h session before weekly in compact mode', () => {
  const session = window(35, 300)
  const weekly = window(70, 10_080)
  const sections = getStatusBarUsageSections(limits('claude', { session, weekly }), 'compact')

  expect(sections).toHaveLength(2)
  expect(sections[0]?.key).toBe('session')
  expect(sections[0]?.window).toBe(session)
  expect(sections[0]?.label).toBe('5h')
  expect(sections[1]?.key).toBe('weekly')
  expect(sections[1]?.window).toBe(weekly)
  expect(sections[1]?.label).toBe('wk')
})

it('keeps one headline when a provider has only a session or only a weekly window', () => {
  const session = window(35, 300)
  const weekly = window(70, 10_080)

  const sessionOnly = getStatusBarUsageSections(limits('claude', { session }), 'compact')
  expect(sessionOnly).toHaveLength(1)
  expect(sessionOnly[0]?.window).toBe(session)
  expect(sessionOnly[0]?.label).toBe('5h')

  const weeklyOnly = getStatusBarUsageSections(limits('claude', { weekly }), 'compact')
  expect(weeklyOnly).toHaveLength(1)
  expect(weeklyOnly[0]?.window).toBe(weekly)
  expect(weeklyOnly[0]?.label).toBe('wk')
})

it('keeps the compact pair when monthly usage is not blocking', () => {
  const session = window(35, 300)
  const weekly = window(70, 10_080)
  const sections = getStatusBarUsageSections(
    limits('kimi', { session, weekly, monthly: window(40, 43_200) }),
    'compact'
  )

  expect(sections).toHaveLength(2)
  expect(sections[0]?.key).toBe('session')
  expect(sections[1]?.key).toBe('weekly')
})

it('falls back to the blocking monthly headline when monthly usage is exhausted', () => {
  const session = window(35, 300)
  const weekly = window(70, 10_080)
  const monthly = window(100, 43_200)
  const sections = getStatusBarUsageSections(
    limits('kimi', { session, weekly, monthly }),
    'compact'
  )

  expect(sections).toHaveLength(1)
  expect(sections[0]?.key).toBe('headline')
  expect(sections[0]?.window).toBe(monthly)
  expect(sections[0]?.label).toBe('30d')
})

it('leaves bucket providers on their single compact headline', () => {
  const p = limits('antigravity', {
    session: window(35, 300),
    weekly: window(70, 10_080),
    buckets: [{ name: 'Gemini models', group: 'Gemini models', ...window(40, 300) }]
  })

  const sections = getStatusBarUsageSections(p, 'compact')

  expect(sections).toHaveLength(1)
  expect(sections[0]?.key).toBe('headline')
})
