import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RelayOuterError } from '../encryption/mobile-relay-e2ee-link'
import type { StableLogicalRpcClient } from '../connection/stable-logical-rpc-client'
import { RelayReconnectController } from './mobile-relay-reconnect-controller'
import { RelayDirectorHttpError } from './mobile-relay-resume-director'
import { MobileE2EEAuthenticationError } from '../encryption/mobile-e2ee-v2-physical-channel'
import { MobileEndpointNudgeRouter } from '../connection/mobile-endpoint-nudge-router'
import { recordNetworkState } from '../connection/connectivity-sequence'

const hostOffline = () => new RelayOuterError(4404)
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the controller reads only getState and getActivePath
const downLogical = {
  getState: () => 'disconnected',
  getActivePath: () => 'lan'
} as never as StableLogicalRpcClient

type Reconnect = RelayReconnectController
// Every synchronous reset trigger: a screen opening the host, pull-to-refresh / Reconnect (both nudge a
// down host as app-resume), and the app returning to the foreground. A network move is tested below.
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

  it('backs a passive held host off to a 60 s worst case', () => {
    const { reconnect, onRetry } = controller()
    const waits = Array.from({ length: 7 }, () => waitBeforeRetry(reconnect, onRetry))
    expect(waits).toEqual([10_000, 20_000, 40_000, 60_000, 60_000, 60_000, 60_000])
  })

  function backedOff() {
    const made = controller()
    for (let i = 0; i < 5; i++) {
      waitBeforeRetry(made.reconnect, made.onRetry)
    }
    made.reconnect.registerFailure(hostOffline())
    return made
  }

  it('a move onto a new network dials at once; repeated callbacks for the same one do not', async () => {
    const { reconnect, onRetry } = backedOff()
    let network = 'home-wifi'
    const router = new MobileEndpointNudgeRouter({
      logical: downLogical,
      controller: reconnect,
      isStopped: () => false,
      isForeground: () => true,
      setForeground: () => {},
      scheduleDirectProbe: () => {},
      readLocalNetwork: async () => network,
      onLocalNetworkArrival: () => {}
    })
    await vi.advanceTimersByTimeAsync(0)
    const before = onRetry.mock.calls.length
    for (let i = 0; i < 5; i++) {
      router.nudge('network-change')
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(onRetry.mock.calls.length - before).toBe(5)
    expect(reconnect.deferral()).toMatchObject({ reason: 'cooldown' })
    network = 'office-wifi'
    router.nudge('network-change')
    await vi.advanceTimersByTimeAsync(0)
    expect(reconnect.deferral()).toBeNull()
    expect(waitBeforeRetry(reconnect, onRetry)).toBe(10_000)
  })

  function cellularRouter(reconnect: Reconnect, state: { current: string }) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the router and controller read only getState and getActivePath
    const logical = {
      getState: () => state.current,
      getActivePath: () => 'lan'
    } as never as StableLogicalRpcClient
    return new MobileEndpointNudgeRouter({
      logical,
      controller: reconnect,
      isStopped: () => false,
      isForeground: () => true,
      setForeground: () => {},
      scheduleDirectProbe: () => {},
      readLocalNetwork: async () => null,
      onLocalNetworkArrival: () => {}
    })
  }
  const settle = () => vi.advanceTimersByTimeAsync(0)

  it('regaining cellular or internet reachability resets once; repeats do not', async () => {
    const { reconnect, onRetry } = backedOff()
    const router = cellularRouter(reconnect, { current: 'disconnected' })
    await settle()
    recordNetworkState(false, 'NONE')
    recordNetworkState(true, 'CELLULAR')
    router.nudge('network-change')
    await settle()
    expect(reconnect.deferral()).toBeNull()
    reconnect.registerFailure(hostOffline())
    const before = onRetry.mock.calls.length
    recordNetworkState(true, 'CELLULAR')
    router.nudge('network-change')
    await settle()
    expect(onRetry.mock.calls.length - before).toBe(1)
    expect(reconnect.deferral()).toMatchObject({ reason: 'cooldown' })
    recordNetworkState(true, 'CELLULAR', false)
    recordNetworkState(true, 'CELLULAR', true)
    router.nudge('network-change')
    await settle()
    expect(reconnect.deferral()).toBeNull()
  })

  it('a restoration seen mid direct dial resets on the next callback', async () => {
    const { reconnect } = backedOff()
    const state = { current: 'connecting' }
    const router = cellularRouter(reconnect, state)
    await settle()
    recordNetworkState(false, 'NONE')
    recordNetworkState(true, 'CELLULAR')
    router.nudge('network-change')
    await settle()
    state.current = 'disconnected'
    expect(reconnect.deferral()).toMatchObject({ reason: 'cooldown' })
    router.nudge('network-change')
    await settle()
    expect(reconnect.deferral()).toBeNull()
  })

  it('a resume after a background handoff owes no second reset', async () => {
    const { reconnect } = backedOff()
    const router = cellularRouter(reconnect, { current: 'disconnected' })
    await settle()
    recordNetworkState(false, 'NONE')
    recordNetworkState(true, 'CELLULAR')
    router.nudge('app-resume')
    await settle()
    reconnect.registerFailure(hostOffline())
    router.nudge('network-change')
    await settle()
    expect(reconnect.deferral()).toMatchObject({ reason: 'cooldown' })
  })

  it('a holder returning inside the demand throttle still gets its retry', () => {
    const { reconnect, onRetry } = controller()
    reconnect.registerFailure(hostOffline())
    reconnect.setHeld(false)
    reconnect.setHeld(true)
    vi.advanceTimersByTime(10_000)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('a Retry-After booked under a gate survives the gate lifting on refresh', () => {
    const { reconnect } = controller()
    reconnect.registerFailure(new MobileE2EEAuthenticationError())
    reconnect.registerFailure(new RelayDirectorHttpError(503, 120_000))
    vi.advanceTimersByTime(10_000)
    reconnect.handleActiveNudge(downLogical, 'app-resume')
    expect(reconnect.deferral()).toMatchObject({ reason: 'cooldown' })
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
    it(`${name} dials at once and restarts the backoff at 5 s`, () => {
      const { reconnect, onRetry } = backedOff()
      const before = onRetry.mock.calls.length
      trigger(reconnect)
      expect(onRetry.mock.calls.length).toBe(before + 1)
      expect(reconnect.deferral()).toBeNull()
      expect(waitBeforeRetry(reconnect, onRetry)).toBe(10_000)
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
