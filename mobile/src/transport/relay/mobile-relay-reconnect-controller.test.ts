import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RelayOuterError } from '../encryption/mobile-relay-e2ee-link'
import { RelayReconnectController } from './mobile-relay-reconnect-controller'
import { RelayDirectorHttpError } from './mobile-relay-resume-director'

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

  it('stops timed offline retries while unheld and redials once when held again', () => {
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

  it('blocks other recovery triggers while paused but not a resume nudge', () => {
    const { reconnect } = controller()
    reconnect.registerFailure(hostOffline())
    reconnect.setHeld(false)
    vi.advanceTimersByTime(60_000)
    expect(reconnect.deferral()).toMatchObject({ reason: 'unheld' })
    reconnect.handleActiveNudge(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the nudge reads only getState and getActivePath
      { getState: () => 'disconnected', getActivePath: () => 'lan' } as never,
      'network-change'
    )
    expect(reconnect.deferral()).toBeNull()
  })

  it('keeps a director Retry-After when a screen reacquires the host', () => {
    const { reconnect, onRetry } = controller()
    reconnect.registerFailure(new RelayDirectorHttpError(503, 120_000))
    reconnect.setHeld(false)
    reconnect.setHeld(true)
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(reconnect.deferral()).toMatchObject({ reason: 'cooldown' })
    vi.advanceTimersByTime(119_000)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('keeps a credential reprobe tick armed when the last holder releases', () => {
    const { reconnect, onRetry } = controller()
    reconnect.armCredentialReprobe()
    reconnect.setHeld(false)
    vi.advanceTimersByTime(20 * 60_000)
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
