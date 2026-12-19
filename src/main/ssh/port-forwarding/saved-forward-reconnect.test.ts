import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSavedForwardReconnect } from './saved-forward-reconnect'

describe('saved forward reconnect', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('retries until nothing is left, with one restore per due time', async () => {
    let failuresLeft = 2
    let restores = 0
    const reconnect = createSavedForwardReconnect({
      retryDelayMs: () => (failuresLeft > 0 ? 30_000 : null),
      restore: async () => {
        restores += 1
        failuresLeft -= 1
      }
    })
    reconnect.schedule('host')
    reconnect.schedule('host')

    await vi.advanceTimersByTimeAsync(30_000)
    expect(restores).toBe(1)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(restores).toBe(2)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(restores).toBe(2)
  })

  it('does not rearm a host cancelled while its restore is in flight', async () => {
    let restores = 0
    let finish = (): void => {}
    const reconnect = createSavedForwardReconnect({
      retryDelayMs: () => 30_000,
      restore: () => {
        restores += 1
        return new Promise<void>((resolve) => {
          finish = resolve
        })
      }
    })
    reconnect.schedule('host')
    await vi.advanceTimersByTimeAsync(30_000)
    reconnect.schedule('host')
    reconnect.cancel('host')
    finish()

    await vi.advanceTimersByTimeAsync(600_000)
    expect(restores).toBe(1)
  })
})
