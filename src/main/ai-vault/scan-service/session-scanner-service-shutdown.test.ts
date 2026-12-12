import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AI_VAULT_SERVICE_PARENT_GONE_EXIT_MS,
  exitAfterParentGone
} from './session-scanner-service-parent-exit'
import { shutdownOnce } from './session-scanner-service-shutdown'

describe('shutdownOnce', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('runs the shutdown once for concurrent calls', async () => {
    const runs = vi.fn(() => Promise.resolve())
    const shutdown = shutdownOnce(runs)

    await Promise.all([shutdown(), shutdown(), shutdown()])
    expect(runs).toHaveBeenCalledTimes(1)
  })

  it('waits for an in-flight shutdown the parent requested before the parent went away', async () => {
    vi.useFakeTimers()
    let settleShutdown = (): void => {}
    const runs = vi.fn(
      () =>
        new Promise<void>((settle) => {
          settleShutdown = settle
        })
    )
    const shutdown = shutdownOnce(runs)
    const exit = vi.fn()

    void shutdown()
    exitAfterParentGone({ shutdown, exit })
    await vi.advanceTimersByTimeAsync(AI_VAULT_SERVICE_PARENT_GONE_EXIT_MS - 1)
    expect(runs).toHaveBeenCalledTimes(1)
    expect(exit).not.toHaveBeenCalled()

    settleShutdown()
    await vi.advanceTimersByTimeAsync(0)
    expect(exit).toHaveBeenCalledExactlyOnceWith(0)
  })
})
