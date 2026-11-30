import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RelayOuterError } from '../encryption/mobile-relay-e2ee-link'
import type { StableLogicalRpcClient } from '../connection/stable-logical-rpc-client'
import { RelayReconnectController } from './mobile-relay-reconnect-controller'
import { RelayDirectorHttpError } from './mobile-relay-resume-director'

const hostOffline = () => new RelayOuterError(4404)
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the controller reads only getState and getActivePath
const downLogical = {
  getState: () => 'disconnected',
  getActivePath: () => 'lan'
} as never as StableLogicalRpcClient

type Reconnect = RelayReconnectController
// Every reset trigger: a screen opening the host, pull-to-refresh / Reconnect (forceReconnect nudges a
// Relay-recovering host as app-resume), the app returning to the foreground, and a network change.
const RESET_TRIGGERS: Record<string, (reconnect: Reconnect) => void> = {
  'screen opens the host': (reconnect) => reconnect.handleDemand(downLogical),
  'pull-to-refresh or Reconnect': (reconnect) =>
    reconnect.handleActiveNudge(downLogical, 'app-resume'),
  'app resume': (reconnect) => reconnect.handleForeground(downLogical, false),
  'network change': (reconnect) => reconnect.handleActiveNudge(downLogical, 'network-change')
}

describe('RelayReconnectController offline backoff', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  // Jitter bytes 0xffff put every wait at its ceiling: the worst case a passive screen sees.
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

  function waitBeforeRetry(reconnect: Reconnect, onRetry: ReturnType<typeof vi.fn>): number {
    const before = onRetry.mock.calls.length
    reconnect.registerFailure(hostOffline())
    let waited = 0
    while (onRetry.mock.calls.length === before && waited < 10 * 60_000) {
      vi.advanceTimersByTime(100)
      waited += 100
    }
    return waited
  }

  it('backs a passive held host off from 5 s to a 60 s cap', () => {
    const { reconnect, onRetry } = controller()
    const waits = Array.from({ length: 8 }, () => waitBeforeRetry(reconnect, onRetry))
    expect(waits).toEqual([5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000, 60_000])
  })

  for (const [name, trigger] of Object.entries(RESET_TRIGGERS)) {
    it(`${name} dials at once and restarts the backoff at 5 s`, () => {
      const { reconnect, onRetry } = controller()
      for (let i = 0; i < 6; i++) {
        waitBeforeRetry(reconnect, onRetry)
      }
      reconnect.registerFailure(hostOffline())
      const before = onRetry.mock.calls.length
      trigger(reconnect)
      expect(onRetry.mock.calls.length).toBe(before + 1)
      expect(reconnect.deferral()).toBeNull()
      expect(waitBeforeRetry(reconnect, onRetry)).toBe(5_000)
    })

    it(`${name} never dials ahead of a director Retry-After`, () => {
      const { reconnect } = controller()
      reconnect.registerFailure(new RelayDirectorHttpError(503, 120_000))
      trigger(reconnect)
      expect(reconnect.deferral()).toMatchObject({ reason: 'cooldown' })
    })
  }

  it('stops timed retries while unheld; a screen opening the host redials', () => {
    const { reconnect, onRetry, onRetryPaused } = controller()
    reconnect.registerFailure(hostOffline())
    reconnect.setHeld(false)
    vi.advanceTimersByTime(60 * 60_000)
    expect(onRetry).not.toHaveBeenCalled()
    expect(onRetryPaused).toHaveBeenCalledTimes(1)
    expect(reconnect.deferral()).toMatchObject({ reason: 'unheld' })
    reconnect.setHeld(true)
    reconnect.handleDemand(downLogical)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('keeps a credential reprobe tick armed when the last holder releases', () => {
    const { reconnect, onRetry } = controller()
    reconnect.armCredentialReprobe()
    reconnect.setHeld(false)
    vi.advanceTimersByTime(20 * 60_000)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})
