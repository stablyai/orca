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
