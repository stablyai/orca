// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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

// Claude's session resets in a minute, then only its weekly reset two days out is pending; Codex resets in 30 minutes.
const providers: ProviderRateLimits[] = [
  reading('codex', NOW + 30 * MINUTE, null),
  reading('claude', NOW + MINUTE, NOW + 2 * 24 * 60 * MINUTE)
]

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  useAppStore.setState({ usageOrder: 'soonest-reset' })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('ranks Soonest reset by the next pending reset at the given time', () => {
  const order = (now: number) =>
    sortUsageRosterProviders(providers, 'soonest-reset', now).map((p) => p.provider)
  expect(order(NOW)).toEqual(['claude', 'codex'])
  expect(order(NOW + 2 * MINUTE)).toEqual(['codex', 'claude'])
})

it('moves a provider with no remaining reset into the trailing group', () => {
  const singleWindowProviders = [
    reading('claude', NOW + MINUTE, null),
    reading('codex', NOW + 30 * MINUTE, null)
  ]
  const order = (now: number) =>
    sortUsageRosterProviders(singleWindowProviders, 'soonest-reset', now).map((p) => p.provider)
  expect(order(NOW)).toEqual(['claude', 'codex'])
  expect(order(NOW + 2 * MINUTE)).toEqual(['codex', 'claude'])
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
