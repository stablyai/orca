import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RelayOuterError } from '../encryption/mobile-relay-e2ee-link'
import { RelayReconnectController } from './mobile-relay-reconnect-controller'

const hostOffline = () => new RelayOuterError(4404)

describe('RelayReconnectController held retries', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  function controller() {
    const onRetry = vi.fn()
    const onRetryPaused = vi.fn()
    const reconnect = new RelayReconnectController(
      {
        now: Date.now,
        randomBytes: () => new Uint8Array([0xff, 0xff]),
        setTimer: (handler, ms) => setTimeout(handler, ms),
        clearTimer: clearTimeout
      },
      onRetry,
      onRetryPaused
    )
    return { reconnect, onRetry, onRetryPaused }
  }

  it('stops timed offline retries while unheld and resumes at the original due time', () => {
    const { reconnect, onRetry, onRetryPaused } = controller()
    reconnect.registerFailure(hostOffline())
    reconnect.setHeld(false)
    vi.advanceTimersByTime(60 * 60_000)
    expect(onRetry).not.toHaveBeenCalled()
    expect(onRetryPaused).toHaveBeenCalledTimes(1)

    reconnect.registerFailure(hostOffline())
    vi.advanceTimersByTime(60 * 60_000)
    expect(onRetry).not.toHaveBeenCalled()

    reconnect.setHeld(true)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('keeps the held offline cadence within 15 s', () => {
    const { reconnect, onRetry } = controller()
    for (let attempt = 1; attempt <= 6; attempt++) {
      reconnect.registerFailure(hostOffline())
      vi.advanceTimersByTime(15_000)
      expect(onRetry).toHaveBeenCalledTimes(attempt)
    }
  })
})
