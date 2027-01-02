// STA-20052: a real connectivity handoff (cellular back, Wi-Fi rejoined, a captive portal cleared,
// another network type) gets each host an immediate Relay dial, at most one per handoff and never
// ahead of a director Retry-After; a repeated report of the same network changes nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RelayOuterError } from '#shared/remote-runtime/relay/client/relay-e2ee-link'
import { RelayDirectorHttpError } from '#shared/remote-runtime/relay/client/relay-director-resolve'
import {
  createStableLogicalRpcClient,
  type StableLogicalRpcClient
} from '../connection/stable-logical-rpc-client'
import { connectivityHandoffs } from '../connection/connectivity-handoff'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { RelayReconnectController } from './mobile-relay-reconnect-controller'
// The phone's own network failing a dial: no answer from the relay at all.
const networkDrop = () => new RelayOuterError(1006)
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the controller reads only getState and getActivePath
const downLogical = {
  getState: () => 'disconnected',
  getActivePath: () => 'lan'
} as never as StableLogicalRpcClient

/** The OS reports the network lost, then back (a handoff). */
function networkComesBack(type = 'cellular'): void {
  connectivityHandoffs.note({ isConnected: false, type: 'none' })
  connectivityHandoffs.note({ isConnected: true, isInternetReachable: true, type })
}

/** iOS repeats its report of an unchanged network. */
function sameNetworkReported(type = 'cellular'): void {
  connectivityHandoffs.note({ isConnected: true, isInternetReachable: true, type })
}

/**
 * A host's controller whose retries really dial: a dial runs only when nothing defers it, and fails
 * with `failure`. `hold()` keeps the next dial open until `failHeld()`. The host starts with an
 * escalated streak: its next scheduled retry is about 30 s (network drops) or 60 s (desktop offline)
 * away.
 */
function host(firstFailure: () => Error = networkDrop, slowDialMs = 0) {
  let failure = firstFailure
  let dials = 0
  let inFlight = false
  let holdNext = false
  let jitter = [0xff, 0xff]
  const reconnect: RelayReconnectController = new RelayReconnectController(
    {
      now: Date.now,
      randomBytes: () => new Uint8Array(jitter),
      setTimer: (handler, ms) => setTimeout(handler, ms),
      clearTimer: clearTimeout
    },
    () => {
      if (inFlight || reconnect.deferral() !== null) {
        return
      }
      dials += 1
      reconnect.failureCount.handoffs.beginDial()
      if (holdNext) {
        holdNext = false
        inFlight = true
        return
      }
      if (slowDialMs > 0) {
        // A dial on a flapping network: open for a while, then the network drops it.
        inFlight = true
        setTimeout(() => {
          inFlight = false
          reconnect.registerFailure(failure())
        }, slowDialMs)
        return
      }
      reconnect.registerFailure(failure())
    }
  )
  sameNetworkReported()
  for (let i = 0; i < 8; i++) {
    reconnect.failureCount.handoffs.beginDial()
    reconnect.registerFailure(failure())
  }
  return {
    reconnect,
    dials: () => dials,
    /** The next scheduled retry's dial stays open until `failHeld()`. */
    holdNextDial: () => {
      holdNext = true
    },
    inFlight: () => inFlight,
    jitter: (bytes: number[]) => {
      jitter = bytes
    },
    failWith: (next: () => Error) => {
      failure = next
    },
    failHeld: (error: Error = failure()) => {
      inFlight = false
      reconnect.registerFailure(error)
    }
  }
}

function handoff(reconnect: RelayReconnectController, type?: string, reports = 1): void {
  networkComesBack(type)
  for (let report = 0; report < reports; report++) {
    reconnect.handleActiveNudge(downLogical, 'network-change')
  }
}

describe('Relay recovery on a connectivity handoff', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('race 1: a dial in flight across the handoff does not swallow it; the new network dials once', () => {
    const { reconnect, dials, holdNextDial, inFlight, failHeld } = host()
    holdNextDial()
    vi.advanceTimersByTime(40_000)
    expect(inFlight()).toBe(true)
    const before = dials()
    const streak = reconnect.failureCount.current()
    handoff(reconnect, 'wifi')
    // The dial from the old network fails afterwards: it counts nothing and books no backoff.
    failHeld()
    expect(reconnect.failureCount.current()).toBe(streak)
    vi.advanceTimersByTime(0)
    expect(dials() - before).toBe(1)
    // That one dial failing books the escalated wait again, not another immediate dial.
    vi.advanceTimersByTime(9_000)
    expect(dials() - before).toBe(1)
  })

  it('retries on the new network when its cooldown expires before the old network timer', () => {
    const { reconnect, holdNextDial, inFlight, jitter } = host()
    vi.advanceTimersByTime(1_000)
    jitter([0x20, 0x00])
    // The handoff dial fails at once; its few-second backoff must not wait out the old ~30 s timer.
    handoff(reconnect, 'wifi')
    holdNextDial()
    vi.advanceTimersByTime(5_000)
    expect(inFlight()).toBe(true)
  })

  it('sustained flapping for 30 s gives a host at most four dials', () => {
    const { reconnect, dials } = host()
    for (let elapsed = 0; elapsed < 30_000; elapsed += 500) {
      handoff(reconnect, elapsed % 1_000 === 0 ? 'wifi' : 'cellular', 2)
      vi.advanceTimersByTime(500)
    }
    expect(dials()).toBeGreaterThanOrEqual(3)
    expect(dials()).toBeLessThanOrEqual(4)
  })

  it('never dials ahead of a director Retry-After, then dials once it passes', () => {
    const { reconnect, dials } = host()
    reconnect.registerFailure(new RelayDirectorHttpError(503, 120_000))
    handoff(reconnect)
    expect(dials()).toBe(0)
    expect(reconnect.deferral()).toMatchObject({ reason: 'cooldown' })
    vi.advanceTimersByTime(120_000)
    expect(dials()).toBe(1)
  })

  it('race 2: a stable session dying across a handoff ends the streak it outlived', () => {
    sameNetworkReported('wifi')
    const reconnect = new RelayReconnectController(
      {
        now: Date.now,
        randomBytes: () => new Uint8Array([0xff, 0xff]),
        setTimer: (handler, ms) => setTimeout(handler, ms),
        clearTimer: clearTimeout
      },
      vi.fn()
    )
    for (let i = 0; i < 6; i++) {
      reconnect.failureCount.handoffs.beginDial()
      reconnect.registerFailure(networkDrop())
    }
    reconnect.failureCount.handoffs.beginDial()
    reconnect.setActiveSession({ getFailure: networkDrop, notifyForeground: () => {} })
    reconnect.failureCount.handoffs.noteConnected()
    vi.advanceTimersByTime(31_000)
    const live = createStableLogicalRpcClient(createFakeRpcClient(), 'relay')
    // The nudge lands while the old socket still reads connected; it dies right after.
    networkComesBack('cellular')
    reconnect.handleActiveNudge(live, 'network-change')
    reconnect.handleStateFailure(live, 'disconnected')
    expect(reconnect.failureCount.current()).toBe(0)
    reconnect.failureCount.handoffs.beginDial()
    reconnect.registerFailure(networkDrop())
    expect(reconnect.failureCount.current()).toBe(1)
  })

  it('triggers one immediate redial when IP changes on the same cellular network type (Android VPN toggle)', () => {
    const { reconnect, dials } = host()
    sameNetworkReported('cellular')
    const before = dials()
    connectivityHandoffs.notePathChange()
    reconnect.handleActiveNudge(downLogical, 'network-change')
    expect(dials() - before).toBe(1)
    vi.advanceTimersByTime(9_000)
    expect(dials() - before).toBe(1)
  })
})
