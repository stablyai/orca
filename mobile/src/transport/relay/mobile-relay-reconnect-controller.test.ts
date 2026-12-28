import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RelayOuterError } from '../../../../src/shared/remote-runtime/relay/client/relay-e2ee-link'
import { MOBILE_RELAY_CLOSE_CODE } from '../../../../src/shared/remote-runtime/relay/mobile-relay-close-codes'
import type { StableLogicalRpcClient } from '../connection/stable-logical-rpc-client'
import { RelayReconnectController } from './mobile-relay-reconnect-controller'
import { RelayDirectorHttpError } from '../../../../src/shared/remote-runtime/relay/client/relay-director-resolve'

const hostOffline = () => new RelayOuterError(4404)
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the controller reads only getState and getActivePath
const downLogical = {
  getState: () => 'disconnected',
  getActivePath: () => 'lan'
} as never as StableLogicalRpcClient

type Reconnect = RelayReconnectController
// Every reset trigger: a screen opening the host, pull-to-refresh / Reconnect (both nudge a down host as
// app-resume), and the app returning to the foreground.
const RESET_TRIGGERS: Record<string, (reconnect: Reconnect) => void> = {
  'screen opens the host': (reconnect) => reconnect.handleDemand(downLogical),
  'pull-to-refresh or Reconnect': (reconnect) =>
    reconnect.handleActiveNudge(downLogical, 'app-resume'),
  'app resume': (reconnect) => reconnect.handleForeground(downLogical, false)
}

describe('RelayReconnectController offline backoff', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  // Jitter bytes 0xffff put every wait at its ceiling: the worst case a passive screen sees.
  function controller(jitter = [0xff, 0xff]) {
    const onRetry = vi.fn()
    const onRetryPaused = vi.fn()
    const reconnect = new RelayReconnectController(
      {
        now: Date.now,
        randomBytes: () => new Uint8Array(jitter),
        setTimer: (handler, ms) => setTimeout(handler, ms),
        clearTimer: clearTimeout
      },
      onRetry,
      onRetryPaused
    )
    return { reconnect, onRetry, onRetryPaused }
  }

  function waitBeforeRetry(
    reconnect: Reconnect,
    onRetry: ReturnType<typeof vi.fn>,
    failure: Error = hostOffline(),
    dial: Parameters<Reconnect['registerFailure']>[2] = {}
  ): number {
    const before = onRetry.mock.calls.length
    reconnect.registerFailure(failure, true, dial)
    let waited = 0
    while (onRetry.mock.calls.length === before && waited < 10 * 60_000) {
      vi.advanceTimersByTime(100)
      waited += 100
    }
    return waited
  }

  function backedOff() {
    const made = controller()
    for (let i = 0; i < 5; i++) {
      waitBeforeRetry(made.reconnect, made.onRetry)
    }
    made.reconnect.registerFailure(hostOffline())
    return made
  }

  it('a reset under a credential gate keeps the gate but drops the escalated offline streak', () => {
    const { reconnect, onRetry } = backedOff()
    reconnect.registerFailure(
      new RelayOuterError(MOBILE_RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, true)
    )
    expect(reconnect.blocksUntilFreshCredential()).toBe(true)
    reconnect.handleDemand(downLogical)
    expect(reconnect.blocksUntilFreshCredential()).toBe(true)
    expect(waitBeforeRetry(reconnect, onRetry)).toBeLessThanOrEqual(10_000)
  })

  it('lets an explicit refresh advance a relay retry that passive focus leaves queued', () => {
    const { reconnect } = controller()
    reconnect.registerFailure(hostOffline())
    reconnect.handleActiveNudge(downLogical, 'focus')
    expect(reconnect.deferral()).toMatchObject({ reason: 'cooldown' })
    reconnect.handleActiveNudge(downLogical, 'app-resume')
    expect(reconnect.deferral()).toBeNull()
  })

  it('a later failure without Retry-After keeps the earlier deadline', () => {
    const { reconnect } = controller()
    reconnect.registerFailure(new RelayDirectorHttpError(503, 120_000))
    vi.advanceTimersByTime(10_000)
    reconnect.registerFailure(hostOffline())
    reconnect.handleDemand(downLogical)
    expect(reconnect.deferral()).toMatchObject({ reason: 'cooldown' })
  })

  for (const [name, trigger] of Object.entries(RESET_TRIGGERS)) {
    it(`${name} never dials ahead of a director Retry-After`, () => {
      const { reconnect } = controller()
      reconnect.registerFailure(new RelayDirectorHttpError(503, 120_000))
      trigger(reconnect)
      expect(reconnect.deferral()).toMatchObject({ reason: 'cooldown' })
    })
  }
})
