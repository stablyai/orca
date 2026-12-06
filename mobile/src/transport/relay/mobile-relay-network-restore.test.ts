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

const hostOffline = () => new RelayOuterError(4404)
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
 * A host's controller whose retries really dial: a dial runs only when nothing defers it, and the
 * desktop is offline, so each dial fails with 4404. `inFlight` holds the next dial open.
 */
function host() {
  let dials = 0
  let inFlight = false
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
      reconnect.beginDial()
      reconnect.registerFailure(hostOffline())
    }
  )
  // Settle the first dial and a long offline streak: retries are a minute apart.
  sameNetworkReported()
  for (let i = 0; i < 5; i++) {
    reconnect.beginDial()
    reconnect.registerFailure(hostOffline())
  }
  return {
    reconnect,
    dials: () => dials,
    hold: () => {
      inFlight = true
      reconnect.beginDial()
    },
    failHeld: (error: Error = hostOffline()) => {
      inFlight = false
      reconnect.registerFailure(error)
    }
  }
}

describe('Relay recovery on a connectivity handoff', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('dials at once when the network comes back, despite a minute-long offline backoff', () => {
    const { reconnect, dials } = host()
    expect(reconnect.deferral()).toMatchObject({ reason: 'cooldown' })
    networkComesBack()
    reconnect.handleActiveNudge(downLogical, 'network-change')
    expect(dials()).toBe(1)
  })

  it('a repeated report of the same network keeps the backoff', () => {
    const { reconnect, dials } = host()
    sameNetworkReported()
    reconnect.handleActiveNudge(downLogical, 'network-change')
    expect(dials()).toBe(0)
    expect(reconnect.deferral()).toMatchObject({ reason: 'cooldown' })
  })

  it('race 1: a dial in flight across the handoff does not swallow it; the new network dials once', () => {
    const { reconnect, dials, hold, failHeld } = host()
    vi.advanceTimersByTime(60_000)
    const before = dials()
    hold()
    networkComesBack('wifi')
    reconnect.handleActiveNudge(downLogical, 'network-change')
    // The dial from the old network fails afterwards: it books no backoff and counts no failure.
    failHeld()
    expect(reconnect.getFailureCount()).toBe(0)
    vi.advanceTimersByTime(0)
    expect(dials() - before).toBe(1)
    // That one dial failing books the ordinary short wait, not another immediate dial.
    vi.advanceTimersByTime(4_000)
    expect(dials() - before).toBe(1)
  })

  it('race 2: a resume that read the new network first is not followed by a second dial', () => {
    const { reconnect, dials } = host()
    networkComesBack()
    // The resume nudge lands before the OS callback for the same handoff.
    reconnect.handleActiveNudge(downLogical, 'app-resume')
    expect(dials()).toBe(1)
    reconnect.handleActiveNudge(downLogical, 'network-change')
    expect(dials()).toBe(1)
    expect(reconnect.deferral()).toMatchObject({ reason: 'cooldown' })
  })

  it('race 3: five handoffs in two seconds, each reported three times, dial once per handoff', () => {
    const { reconnect, dials } = host()
    for (let flap = 0; flap < 5; flap++) {
      networkComesBack(flap % 2 === 0 ? 'wifi' : 'cellular')
      for (let report = 0; report < 3; report++) {
        reconnect.handleActiveNudge(downLogical, 'network-change')
      }
      vi.advanceTimersByTime(400)
    }
    expect(dials()).toBe(5)
  })

  it('race 4: a handoff under a credential gate keeps the gate and drops the escalated streak', () => {
    const { reconnect, dials } = host()
    reconnect.registerFailure(
      new RelayOuterError(MOBILE_RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, true)
    )
    expect(reconnect.blocksUntilFreshCredential()).toBe(true)
    networkComesBack()
    reconnect.handleActiveNudge(downLogical, 'network-change')
    expect(reconnect.blocksUntilFreshCredential()).toBe(true)
    expect(reconnect.getFailureCount()).toBe(0)
    expect(dials()).toBe(0)
  })

  it('never dials ahead of a director Retry-After, then dials once it passes', () => {
    const { reconnect, dials } = host()
    reconnect.registerFailure(new RelayDirectorHttpError(503, 120_000))
    networkComesBack()
    reconnect.handleActiveNudge(downLogical, 'network-change')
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
