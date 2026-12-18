import { describe, expect, it } from 'vitest'
import { MobileEndpointHysteresis } from './mobile-endpoint-hysteresis'
import { isDirectMeaningfullyFaster } from '../relay/mobile-direct-path-latency'

function successes(hysteresis: MobileEndpointHysteresis, times: number[]): boolean[] {
  return times.map((at) => hysteresis.recordDirectSuccess(at))
}

describe('MobileEndpointHysteresis', () => {
  it('switches on the third consecutive sample at least 10 s after the first', () => {
    expect(successes(new MobileEndpointHysteresis(), [0, 5_000, 10_000])).toEqual([
      false,
      false,
      true
    ])
  })

  it('keeps the streak across a Relay-to-Relay replacement but not across a fallback from live LAN', () => {
    const swapped = new MobileEndpointHysteresis()
    successes(swapped, [0, 5_000])
    swapped.recordRelayTakeover(7_000, false)
    expect(swapped.recordDirectSuccess(10_000)).toBe(true)

    const fellBack = new MobileEndpointHysteresis()
    successes(fellBack, [0, 5_000])
    fellBack.recordRelayTakeover(7_000, true)
    expect(successes(fellBack, [10_000, 15_000, 20_000, 66_000, 71_000, 76_000])).toEqual([
      false,
      false,
      false,
      false,
      false,
      true
    ])
  })

  it('drops a streak whose samples are too far apart or straddle the background', () => {
    const stale = new MobileEndpointHysteresis()
    expect(successes(stale, [0, 5_000, 30_000])).toEqual([false, false, false])

    // The gap runs from the last success to the next probe's start, not across its slow handshake.
    const slow = new MobileEndpointHysteresis()
    expect(
      [slow.recordDirectSuccess(5_500, 0), slow.recordDirectSuccess(16_000, 10_500)].concat(
        slow.recordDirectSuccess(26_500, 21_000)
      )
    ).toEqual([false, false, true])

    const backgrounded = new MobileEndpointHysteresis()
    successes(backgrounded, [0, 5_000])
    backgrounded.resetStreak()
    expect(backgrounded.recordDirectSuccess(10_000)).toBe(false)
  })

  it('backs off after a not-faster answer, including on a fresh network arrival', () => {
    const hysteresis = new MobileEndpointHysteresis()
    hysteresis.recordNetworkArrival()
    hysteresis.recordDirectNotFaster(0)
    expect(hysteresis.isArrival()).toBe(false)
    expect(hysteresis.canProbe(59_000, true)).toBe(false)
    expect(hysteresis.canProbe(60_000, true)).toBe(true)
    // A suspended Relay still tries the reachable LAN first.
    expect(hysteresis.canProbe(1_000)).toBe(true)
  })
})

describe('isDirectMeaningfullyFaster', () => {
  it('needs both 15 ms and 25% of the Relay round trip', () => {
    expect(isDirectMeaningfullyFaster(5, 80)).toBe(true)
    expect(isDirectMeaningfullyFaster(35, 40)).toBe(false)
    expect(isDirectMeaningfullyFaster(10, 24)).toBe(false)
    expect(isDirectMeaningfullyFaster(10, 25)).toBe(true)
    expect(isDirectMeaningfullyFaster(160, 200)).toBe(false)
    expect(isDirectMeaningfullyFaster(150, 200)).toBe(true)
  })

  it('treats a silent Relay as slower and a silent direct path as never faster', () => {
    expect(isDirectMeaningfullyFaster(5, null)).toBe(true)
    expect(isDirectMeaningfullyFaster(null, 80)).toBe(false)
  })
})
