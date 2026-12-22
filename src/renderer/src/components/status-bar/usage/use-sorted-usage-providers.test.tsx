// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { normalizeUsageOrder } from '../../../../../shared/agent-usage/display/usage-order'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { useAppStore } from '../../../store/index'
import { sortUsageRosterProviders } from './usage-headline-sections'
import { useSortedUsageProviders } from './use-sorted-usage-providers'

const NOW = Date.UTC(2026, 11, 12, 12, 0, 0)
const MINUTE = 60_000

function reading(
  provider: ProviderRateLimits['provider'],
  sessionResetsAt: number,
  weeklyResetsAt: number | null
): ProviderRateLimits {
  return {
    provider,
    status: 'ok',
    session: {
      usedPercent: 40,
      windowMinutes: 300,
      resetsAt: sessionResetsAt,
      resetDescription: null
    },
    weekly:
      weeklyResetsAt === null
        ? null
        : {
            usedPercent: 20,
            windowMinutes: 10_080,
            resetsAt: weeklyResetsAt,
            resetDescription: null
          },
    updatedAt: NOW,
    error: null
  }
}

function usedReading(
  provider: ProviderRateLimits['provider'],
  usedPercent: number,
  resetsAt: number
): ProviderRateLimits {
  return {
    ...reading(provider, resetsAt, null),
    session: { usedPercent, windowMinutes: 300, resetsAt, resetDescription: null }
  }
}

function noReading(provider: ProviderRateLimits['provider']): ProviderRateLimits {
  return {
    provider,
    status: 'error',
    session: null,
    weekly: null,
    updatedAt: NOW,
    error: 'Could not read usage'
  }
}

// Claude's session resets in a minute, then only its weekly reset two days out is pending; Codex resets in 30 minutes.
const providers: ProviderRateLimits[] = [
  reading('codex', NOW + 30 * MINUTE, null),
  reading('claude', NOW + MINUTE, NOW + 2 * 24 * 60 * MINUTE)
]

const originalUsageOrder = useAppStore.getState().usageOrder

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  useAppStore.setState({ usageOrder: 'soonest-reset' })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  useAppStore.setState({ usageOrder: originalUsageOrder })
})

it('ranks Soonest reset by the next pending reset at the given time', () => {
  const order = (now: number) =>
    sortUsageRosterProviders(providers, 'soonest-reset', now).map((p) => p.provider)
  expect(order(NOW)).toEqual(['claude', 'codex'])
  expect(order(NOW + 2 * MINUTE)).toEqual(['codex', 'claude'])
})

it('moves a provider with no remaining reset into the trailing group', () => {
  // Gemini resets in two days, so Claude must trail every pending reset; Kimi has no reading.
  const singleWindowProviders = [
    reading('claude', NOW + MINUTE, null),
    reading('codex', NOW + 30 * MINUTE, null),
    reading('gemini', NOW + 2 * 24 * 60 * MINUTE, null),
    noReading('kimi')
  ]
  const order = (now: number) =>
    sortUsageRosterProviders(singleWindowProviders, 'soonest-reset', now).map((p) => p.provider)
  expect(order(NOW)).toEqual(['claude', 'codex', 'gemini', 'kimi'])
  expect(order(NOW + 2 * MINUTE)).toEqual(['codex', 'gemini', 'claude', 'kimi'])
})

it('re-sorts when a reset passes, with the same provider data', () => {
  const { result } = renderHook(() => useSortedUsageProviders(providers))
  expect(result.current.map((p) => p.provider)).toEqual(['claude', 'codex'])

  // Why steps: the clock schedules its next wake after each render, as it does between real timer firings.
  for (let step = 0; step < 4; step++) {
    act(() => {
      vi.advanceTimersByTime(MINUTE / 2)
    })
  }

  expect(result.current.map((p) => p.provider)).toEqual(['codex', 'claude'])
})

// Claude has used the most and resets last; Codex has used the least; Gemini sits between.
const usedProviders: ProviderRateLimits[] = [
  usedReading('gemini', 50, NOW + 20 * MINUTE),
  usedReading('claude', 80, NOW + 40 * MINUTE),
  usedReading('codex', 10, NOW + 10 * MINUTE)
]

it('ranks Most left by the lowest use, the reverse of Least left', () => {
  const order = (usageOrder: 'least-left' | 'most-left') =>
    sortUsageRosterProviders(usedProviders, usageOrder, NOW).map((p) => p.provider)
  expect(order('least-left')).toEqual(['claude', 'gemini', 'codex'])
  expect(order('most-left')).toEqual(['codex', 'gemini', 'claude'])
})

it('keeps the given order for Fixed, a provider with no reading included', () => {
  const given = [usedProviders[0], noReading('kimi'), usedProviders[1], usedProviders[2]]
  expect(sortUsageRosterProviders(given, 'fixed', NOW).map((p) => p.provider)).toEqual([
    'gemini',
    'kimi',
    'claude',
    'codex'
  ])
})

it.each(['least-left', 'most-left', 'soonest-reset'] as const)(
  'puts a provider with no reading last for %s',
  (usageOrder) => {
    const given = [noReading('kimi'), ...usedProviders]
    const sorted = sortUsageRosterProviders(given, usageOrder, NOW).map((p) => p.provider)
    expect(sorted).toHaveLength(4)
    expect(sorted.at(-1)).toBe('kimi')
  }
)

it('reads an unknown order as Least left', () => {
  expect(normalizeUsageOrder('newest-first')).toBe('least-left')
  expect(normalizeUsageOrder(undefined)).toBe('least-left')
  expect(normalizeUsageOrder('most-left')).toBe('most-left')
  expect(
    sortUsageRosterProviders(usedProviders, normalizeUsageOrder('newest-first'), NOW).map(
      (p) => p.provider
    )
  ).toEqual(['claude', 'gemini', 'codex'])
})
