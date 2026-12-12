// STA-20052: a real connectivity handoff (cellular back, Wi-Fi rejoined, a captive portal cleared,
// another network type) gets each host an immediate Relay dial, at most one per handoff and never
// ahead of a director Retry-After; a repeated report of the same network changes nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RelayOuterError } from '../../../../src/shared/remote-runtime/relay/client/relay-e2ee-link'
import { RelayDirectorHttpError } from '../../../../src/shared/remote-runtime/relay/client/relay-director-resolve'
import { MOBILE_RELAY_CLOSE_CODE } from '../../../../src/shared/remote-runtime/relay/mobile-relay-close-codes'
import type { StableLogicalRpcClient } from '../connection/stable-logical-rpc-client'
import { ConnectivityHandoffs, connectivityHandoffs } from '../connection/connectivity-handoff'
import { RelayReconnectController } from './mobile-relay-reconnect-controller'
import { RELAY_HANDOFF_REDIAL_WINDOW_MS } from './relay-connectivity-handoff'

const hostOffline = () => new RelayOuterError(4404)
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
  const reconnect: RelayReconnectController = new RelayReconnectController(
    {
      now: Date.now,
      randomBytes: () => new Uint8Array([0xff, 0xff]),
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

  it('dials at once when the network comes back, ahead of an escalated backoff', () => {
    const { reconnect, dials } = host()
    expect(reconnect.deferral()).toMatchObject({ reason: 'cooldown' })
    handoff(reconnect)
    expect(dials()).toBe(1)
  })

  it('a repeated report of the same network keeps the backoff', () => {
    const { reconnect, dials } = host()
    sameNetworkReported()
    reconnect.handleActiveNudge(downLogical, 'network-change')
    expect(dials()).toBe(0)
    expect(reconnect.deferral()).toMatchObject({ reason: 'cooldown' })
  })

  it('keeps the ordinary backoff for a host whose last answer was HOST_OFFLINE', () => {
    const { reconnect, dials } = host(hostOffline)
    handoff(reconnect)
    vi.advanceTimersByTime(15_000)
    expect(dials()).toBe(0)
    expect(reconnect.deferral()).toMatchObject({ reason: 'cooldown' })
  })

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

  it('an in-flight dial answered HOST_OFFLINE after the handoff gets no immediate redial', () => {
    const { reconnect, dials, holdNextDial, inFlight, failHeld } = host()
    holdNextDial()
    vi.advanceTimersByTime(40_000)
    expect(inFlight()).toBe(true)
    const before = dials()
    handoff(reconnect, 'wifi')
    failHeld(hostOffline())
    vi.advanceTimersByTime(4_000)
    expect(dials() - before).toBe(0)
  })

  it('race 2: a resume before the network callback in the same flap dials once; the handoff trails', () => {
    const { reconnect, dials } = host()
    reconnect.handleActiveNudge(downLogical, 'app-resume')
    expect(dials()).toBe(1)
    // The OS callback for the same flap lands right after the resume's dial: no second dial now.
    handoff(reconnect)
    expect(dials()).toBe(1)
    expect(reconnect.failureCount.handoffs.trailingPending).toBe(true)
    // The handoff gets its one trailing dial at the window's end.
    vi.advanceTimersByTime(RELAY_HANDOFF_REDIAL_WINDOW_MS - 1)
    const beforeTrailing = dials()
    vi.advanceTimersByTime(1)
    expect(reconnect.failureCount.handoffs.trailingPending).toBe(false)
    expect(dials()).toBe(beforeTrailing + 1)
  })

  it('flapping while dials stay in flight and fail later never loops: at most four dials in 30 s', () => {
    const { reconnect, dials } = host(networkDrop, 1_200)
    for (let elapsed = 0; elapsed < 30_000; elapsed += 500) {
      handoff(reconnect, elapsed % 1_000 === 0 ? 'wifi' : 'cellular')
      vi.advanceTimersByTime(500)
    }
    expect(dials()).toBeGreaterThanOrEqual(3)
    expect(dials()).toBeLessThanOrEqual(4)
  })

  it('teardown cancels a pending trailing dial', () => {
    const { reconnect, dials } = host()
    handoff(reconnect)
    handoff(reconnect)
    expect(dials()).toBe(1)
    expect(reconnect.failureCount.handoffs.trailingPending).toBe(true)
    reconnect.clear()
    expect(reconnect.failureCount.handoffs.trailingPending).toBe(false)
    vi.advanceTimersByTime(RELAY_HANDOFF_REDIAL_WINDOW_MS * 2)
    expect(dials()).toBe(1)
  })

  it('a screen opening the host replaces a pending trailing dial with its own', () => {
    const { reconnect, dials } = host()
    handoff(reconnect)
    vi.advanceTimersByTime(1_000)
    handoff(reconnect)
    expect(reconnect.failureCount.handoffs.trailingPending).toBe(true)
    reconnect.handleDemand(downLogical)
    expect(dials()).toBe(2)
    expect(reconnect.failureCount.handoffs.trailingPending).toBe(false)
  })

  it('a session after a HOST_OFFLINE answer re-enables the handoff dial', () => {
    const { reconnect, dials, failWith } = host(hostOffline)
    handoff(reconnect)
    expect(dials()).toBe(0)
    // The desktop came back: a session was established, then the phone's network dropped it.
    reconnect.failureCount.handoffs.noteConnected()
    failWith(networkDrop)
    handoff(reconnect)
    expect(dials()).toBe(1)
  })

  it('race 3: five handoffs in two seconds, each reported three times, collapse into one trailing dial', () => {
    const { reconnect, dials } = host()
    for (let flap = 0; flap < 5; flap++) {
      handoff(reconnect, flap % 2 === 0 ? 'wifi' : 'cellular', 3)
      vi.advanceTimersByTime(400)
    }
    expect(dials()).toBe(1)
    vi.advanceTimersByTime(RELAY_HANDOFF_REDIAL_WINDOW_MS)
    expect(dials()).toBe(2)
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

  it('race 4: a handoff under a credential gate keeps the gate and dials nothing', () => {
    const { reconnect, dials } = host()
    reconnect.registerFailure(
      new RelayOuterError(MOBILE_RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, true)
    )
    expect(reconnect.blocksUntilFreshCredential()).toBe(true)
    handoff(reconnect)
    expect(reconnect.blocksUntilFreshCredential()).toBe(true)
    expect(dials()).toBe(0)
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

  it('a direct return with rejected credentials keeps the Retry-After floor for later reprobes', () => {
    const { reconnect } = host()
    reconnect.registerFailure(new RelayDirectorHttpError(503, 120_000))
    reconnect.recordRejectedCredential(1)
    expect(reconnect.resetForDirectConnection()).toBe(true)
    reconnect.acceptFreshCredential(2)
    expect(reconnect.deferral()).toMatchObject({ reason: 'cooldown' })
  })
})

describe('ConnectivityHandoffs', () => {
  it('counts a restoration or a move to another network type, not a repeat or the first report', () => {
    const handoffs = new ConnectivityHandoffs()
    handoffs.note({ isConnected: true, isInternetReachable: true, type: 'wifi' })
    handoffs.note({ isConnected: true, isInternetReachable: true, type: 'wifi' })
    expect(handoffs.current()).toBe(0)
    handoffs.note({ isConnected: false, type: 'none' })
    handoffs.note({ isConnected: true, isInternetReachable: true, type: 'wifi' })
    expect(handoffs.current()).toBe(1)
    handoffs.note({ isConnected: true, isInternetReachable: true, type: 'cellular' })
    expect(handoffs.current()).toBe(2)
    // A captive portal: connected but not reachable, then cleared.
    handoffs.note({ isConnected: true, isInternetReachable: false, type: 'wifi' })
    handoffs.note({ isConnected: true, isInternetReachable: true, type: 'wifi' })
    expect(handoffs.current()).toBe(3)
  })
})
