import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAiVaultServiceReadyWaiter } from './session-scanner-service-ready-waiter'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('AI Vault service readiness deadline', () => {
  it('does not count time main spent blocked or asleep, but still expires a child that never answers', () => {
    vi.useFakeTimers()
    const onTimeout = vi.fn()
    createAiVaultServiceReadyWaiter(5_000, onTimeout)
    const now = performance.now()
    const clock = vi.spyOn(performance, 'now').mockReturnValue(now + 12_000)
    vi.advanceTimersByTime(5_000)
    expect(onTimeout).not.toHaveBeenCalled()

    clock.mockReturnValue(now + 17_000)
    vi.advanceTimersByTime(5_000)
    expect(onTimeout).toHaveBeenCalledOnce()
  })
})
