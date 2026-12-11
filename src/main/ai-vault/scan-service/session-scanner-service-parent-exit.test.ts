import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AI_VAULT_SERVICE_PARENT_GONE_EXIT_MS,
  exitAfterParentGone
} from './session-scanner-service-parent-exit'

describe('exitAfterParentGone', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('exits once shutdown settles, before the grace elapses', async () => {
    vi.useFakeTimers()
    let settleShutdown = (): void => {}
    const shutdown = vi.fn(
      () =>
        new Promise<void>((settle) => {
          settleShutdown = settle
        })
    )
    const exit = vi.fn()

    exitAfterParentGone({ shutdown, exit })
    await vi.advanceTimersByTimeAsync(AI_VAULT_SERVICE_PARENT_GONE_EXIT_MS - 1)
    expect(exit).not.toHaveBeenCalled()

    settleShutdown()
    await vi.advanceTimersByTimeAsync(0)
    expect(exit).toHaveBeenCalledExactlyOnceWith(0)
  })

  it('exits at the grace when shutdown never settles', async () => {
    vi.useFakeTimers()
    const exit = vi.fn()

    exitAfterParentGone({ shutdown: () => new Promise<void>(() => {}), exit })
    await vi.advanceTimersByTimeAsync(AI_VAULT_SERVICE_PARENT_GONE_EXIT_MS - 1)
    expect(exit).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(exit).toHaveBeenCalledExactlyOnceWith(0)
  })

  it('exits once when shutdown rejects', async () => {
    const exit = vi.fn()

    exitAfterParentGone({ shutdown: () => Promise.reject(new Error('flush failed')), exit })
    await vi.waitFor(() => expect(exit).toHaveBeenCalledExactlyOnceWith(0))
  })
})
