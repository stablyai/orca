// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { hostUsageClockTimes } from './host-usage-rows'
import { useResetCountdownClock } from './useResetCountdownClock'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it.each([0, 1, 2])('updates the clock for %s available reset credits', async (count) => {
  vi.useFakeTimers()
  const now = 1_800_000_000_000
  vi.setSystemTime(now)
  const limits: ProviderRateLimits = {
    provider: 'codex',
    session: null,
    weekly: null,
    updatedAt: 0,
    status: 'ok',
    error: null,
    rateLimitResetCredits: { availableCount: count, nextExpiresAt: now + 61_000 }
  }
  const { result } = renderHook(() => useResetCountdownClock(hostUsageClockTimes([limits])))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_001)
  })
  expect(result.current).toBe(count ? now + 1_001 : now)
})

it('removes an expired window at its reset without another snapshot', async () => {
  vi.useFakeTimers()
  const now = 1_800_000_000_000
  vi.setSystemTime(now)
  const limits: ProviderRateLimits = {
    provider: 'claude',
    session: { usedPercent: 42, windowMinutes: 300, resetsAt: now + 1_000, resetDescription: null },
    weekly: {
      usedPercent: 30,
      windowMinutes: 10080,
      resetsAt: now + 61_000,
      resetDescription: null
    },
    updatedAt: now - 1_500,
    status: 'ok',
    error: null
  }
  const { hostUsageRows } = await import('./host-usage-rows')
  const { result } = renderHook(() => {
    const currentTime = useResetCountdownClock(hostUsageClockTimes([limits]))
    return hostUsageRows([limits], {}, currentTime)[0]
  })
  expect(result.current.limits.session?.usedPercent).toBe(42)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_001)
  })
  expect(result.current.limits.session).toBeNull()
  expect(result.current.limits.weekly?.usedPercent).toBe(30)
  expect(result.current.snapshotState).toBe('reset')
})

it('withholds the credit count when the next credit expires without another snapshot', async () => {
  vi.useFakeTimers()
  const now = 1_800_000_000_000
  vi.setSystemTime(now)
  const limits: ProviderRateLimits = {
    provider: 'codex',
    session: null,
    weekly: null,
    updatedAt: now - 1_500,
    status: 'ok',
    error: null,
    rateLimitResetCredits: { availableCount: 2, nextExpiresAt: now + 1_000 }
  }
  const { hostUsageRows } = await import('./host-usage-rows')
  const { result } = renderHook(() => {
    const currentTime = useResetCountdownClock(hostUsageClockTimes([limits]))
    return hostUsageRows([limits], {}, currentTime)[0]
  })
  expect(result.current.limits.rateLimitResetCredits?.availableCount).toBe(2)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_001)
  })
  expect(result.current.limits.rateLimitResetCredits).toBeNull()
  expect(result.current.creditsExpired).toBe(true)
})
