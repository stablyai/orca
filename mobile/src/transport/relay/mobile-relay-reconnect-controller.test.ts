import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RelayOuterError } from '../../../../src/shared/remote-runtime/relay/client/relay-e2ee-link'
import { MOBILE_RELAY_CLOSE_CODE } from '../../../../src/shared/remote-runtime/relay/mobile-relay-close-codes'
import type { StableLogicalRpcClient } from '../connection/stable-logical-rpc-client'
import { RelayReconnectController } from './mobile-relay-reconnect-controller'
import { RelayDirectorHttpError } from '../../../../src/shared/remote-runtime/relay/client/relay-director-resolve'
import { PairedE2EEAuthenticationError as MobileE2EEAuthenticationError } from '../../../../src/shared/remote-runtime/relay/client/paired-e2ee-v2-physical-channel'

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

  it('backs a passive held host off to a 60 s worst case', () => {
    const { reconnect, onRetry } = controller()
    const waits = Array.from({ length: 7 }, () => waitBeforeRetry(reconnect, onRetry))
    expect(waits).toEqual([10_000, 20_000, 40_000, 60_000, 60_000, 60_000, 60_000])
  })

  it('gives a computer that was just there one 7-8 s redial, and one never reached none', () => {
    const connect = (reconnect: Reconnect) => {
      reconnect.setActiveSession({ getFailure: () => null, notifyForeground: vi.fn() })
      reconnect.failureCount.noteSession()
    }
    const neverReached = controller()
    neverReached.reconnect.handleDemand(downLogical)
    expect(waitBeforeRetry(neverReached.reconnect, neverReached.onRetry)).toBe(10_000)

    const { reconnect, onRetry } = controller()
    connect(reconnect)
    vi.advanceTimersByTime(30_000)
    const waits = [new RelayOuterError(4408), ...Array.from({ length: 4 }, hostOffline)].map(
      (failure) => waitBeforeRetry(reconnect, onRetry, failure)
    )
    // The early try is an extra one: 8 + 12 s is the 20 s wait there would be without it, and 40 s follows.
    expect(waits).toEqual([500, 8_000, 12_000, 40_000, 60_000])
    // Opening the host again and again restarts the backoff but earns no further redial.
    reconnect.handleDemand(downLogical)
    expect(waitBeforeRetry(reconnect, onRetry)).toBe(10_000)
    // Sessions too short to end the streak do not each earn one.
    connect(reconnect)
    expect(waitBeforeRetry(reconnect, onRetry)).toBe(8_000)
    connect(reconnect)
    expect(waitBeforeRetry(reconnect, onRetry)).toBe(40_000)
    // An ordinary redial that comes sooner anyway takes its place.
    const soon = controller([0, 0])
    connect(soon.reconnect)
    expect(waitBeforeRetry(soon.reconnect, soon.onRetry)).toBe(5_000)
    expect(waitBeforeRetry(soon.reconnect, soon.onRetry)).toBe(10_000)
  })

  describe('1001 close', () => {
    const dropped = () => new RelayOuterError(1006)
    const closed1001 = () => new RelayOuterError(1001)
    const live = { getFailure: () => null, notifyForeground: vi.fn() }
    const waitsFor = (reconnect: Reconnect, onRetry: ReturnType<typeof vi.fn>, failures: Error[]) =>
      failures.map((failure) => waitBeforeRetry(reconnect, onRetry, failure))

    it('takes one 1-2 s quick redial mid-streak, then keeps backing off', () => {
      const { reconnect, onRetry } = controller()
      const waits = waitsFor(reconnect, onRetry, [
        dropped(),
        dropped(),
        dropped(),
        closed1001(),
        closed1001()
      ])
      // The first 1001 waits 2 s, not the fourth step's 4 s; the second takes the fifth step's 8 s.
      expect(waits).toEqual([500, 1_000, 2_000, 2_000, 8_000])
    })

    it('waits at least 1 s at the low end of the jitter', () => {
      const { reconnect, onRetry } = controller([0, 0])
      expect(waitsFor(reconnect, onRetry, [dropped(), closed1001()])).toEqual([300, 1_000])
    })

    it('never redials ahead of a booked Retry-After', () => {
      const { reconnect, onRetry } = controller()
      reconnect.registerFailure(new RelayDirectorHttpError(503, 5_000))
      vi.advanceTimersByTime(1_000)
      onRetry.mockClear()
      expect(waitBeforeRetry(reconnect, onRetry, closed1001())).toBe(4_000)
    })

    it('re-arms after a 30 s stable connection, not after a short one', () => {
      const { reconnect, onRetry } = controller()
      waitBeforeRetry(reconnect, onRetry, closed1001())
      reconnect.setActiveSession(live)
      vi.advanceTimersByTime(30_000)
      expect(waitBeforeRetry(reconnect, onRetry, closed1001())).toBe(2_000)
      reconnect.setActiveSession(live)
      vi.advanceTimersByTime(5_000)
      expect(waitBeforeRetry(reconnect, onRetry, closed1001())).toBe(1_000)
    })

    it('gets no quick redial when the relay hello refused it', () => {
      const { reconnect, onRetry } = controller()
      expect(waitBeforeRetry(reconnect, onRetry, new RelayOuterError(1001, true))).toBe(500)
    })

    it('keeps the allowance through an unscheduled failure', () => {
      const { reconnect, onRetry } = controller()
      reconnect.registerFailure(closed1001(), false)
      expect(waitBeforeRetry(reconnect, onRetry, closed1001())).toBe(2_000)
    })
  })

  describe('failed spare dial beside a live session', () => {
    const spare = { spare: true }
    function liveController() {
      const made = controller()
      made.reconnect.setActiveSession({ getFailure: () => null, notifyForeground: vi.fn() })
      return made
    }
    const spareWaits = (reconnect: Reconnect, failure: () => Error, count: number) =>
      Array.from({ length: count }, () => {
        reconnect.registerFailure(failure(), false, spare)
        const wait = reconnect.retryDelayMs(0)
        vi.advanceTimersByTime(wait ?? 0)
        return wait
      })

    it('backs off on its own jittered streak up to 60 s', () => {
      const { reconnect, onRetry } = liveController()
      expect(spareWaits(reconnect, () => new RelayOuterError(1006), 6)).toEqual([
        4_999, 9_999, 19_999, 39_999, 59_999, 59_999
      ])
      expect(onRetry).not.toHaveBeenCalled()
    })

    it('starts slower when the host is offline or the cell is draining', () => {
      const { reconnect } = liveController()
      expect(spareWaits(reconnect, () => new RelayOuterError(4503), 3)).toEqual([
        14_999, 29_999, 59_999
      ])
    })

    it('never retries ahead of a Retry-After', () => {
      const { reconnect } = liveController()
      reconnect.registerFailure(new RelayDirectorHttpError(429, 60_000), false, spare)
      expect(reconnect.retryDelayMs(5_000)).toBe(60_000)
    })

    it('restarts its streak after a relay connection and leaves the live streak alone', () => {
      const { reconnect, onRetry } = liveController()
      spareWaits(reconnect, () => new RelayOuterError(1006), 3)
      reconnect.failureCount.noteSession()
      expect(spareWaits(reconnect, () => new RelayOuterError(1006), 1)).toEqual([4_999])
      // The live session's own first failure still takes the first transport step and its 1001 allowance.
      expect(waitBeforeRetry(reconnect, onRetry, new RelayOuterError(1001))).toBe(2_000)
    })
  })

  describe('director 401', () => {
    const refused = () => new RelayDirectorHttpError(401, null)
    const live = { getFailure: () => null, notifyForeground: vi.fn() }

    function reporting() {
      const made = controller()
      const reachability: string[] = []
      made.reconnect.reportRecoveryTo({
        setRecoveryAttempt: () => {},
        setPairingRejected: () => {},
        setRelayHostReachability: (next) => reachability.push(next)
      })
      return { ...made, reachability }
    }

    // Two refusals 90 s apart; the second books the first slow wait.
    function refusedFor90s(made = reporting()) {
      waitBeforeRetry(made.reconnect, made.onRetry, refused())
      vi.advanceTimersByTime(90_000)
      return { ...made, slowWait: waitBeforeRetry(made.reconnect, made.onRetry, refused()) }
    }

    it('keeps the normal backoff while refusals are only seconds old', () => {
      const { reconnect, onRetry } = reporting()
      const waits = [refused(), refused(), refused()].map((failure) =>
        waitBeforeRetry(reconnect, onRetry, failure)
      )
      expect(waits).toEqual([500, 1_000, 2_000])
    })

    it('reprobes slowly once refusals have lasted 90 s, as the screen shows it refused', () => {
      const { reconnect, onRetry, slowWait, reachability } = refusedFor90s()
      expect(slowWait).toBe(75_000)
      expect(reachability.at(-1)).toBe('credential-refused')
      expect(waitBeforeRetry(reconnect, onRetry, refused())).toBe(150_000)
    })

    it('starts a new streak when the last refusal is long past its wait', () => {
      const { reconnect, onRetry } = reporting()
      waitBeforeRetry(reconnect, onRetry, refused())
      vi.advanceTimersByTime(60 * 60_000)
      expect(waitBeforeRetry(reconnect, onRetry, refused())).toBe(1_000)
    })

    // With a pending credential an attempt can end on pending's verdict-less cell answer after the 401.
    it('paces a pending attempt by its director refusal and publishes refused only with the slow wait', () => {
      const { reconnect, onRetry, reachability } = reporting()
      const pendingAttempt = () =>
        waitBeforeRetry(reconnect, onRetry, new RelayOuterError(4409), {
          directorRefusal: refused()
        })
      expect(pendingAttempt()).toBe(500)
      vi.advanceTimersByTime(90_000)
      expect(reachability).not.toContain('credential-refused')
      expect(pendingAttempt()).toBe(75_000)
      expect(reachability.at(-1)).toBe('credential-refused')
    })

    it('starts the slow cadence at its shortest wait after a long run of other failures', () => {
      const made = reporting()
      for (let i = 0; i < 7; i++) {
        waitBeforeRetry(made.reconnect, made.onRetry, new RelayOuterError(1006))
      }
      expect(refusedFor90s(made).slowWait).toBe(75_000)
    })

    it('another failure restarts the streak on the normal backoff', () => {
      const { reconnect, onRetry } = refusedFor90s()
      expect(waitBeforeRetry(reconnect, onRetry, new RelayOuterError(1006))).toBe(2_000)
      expect(waitBeforeRetry(reconnect, onRetry, refused())).toBe(4_000)
    })

    it('an authenticated relay restarts the streak', () => {
      const { reconnect, onRetry } = refusedFor90s()
      reconnect.setActiveSession(live)
      expect(waitBeforeRetry(reconnect, onRetry, refused())).toBe(2_000)
    })

    it('a direct connection restarts the streak', () => {
      const { reconnect, onRetry } = refusedFor90s()
      expect(reconnect.resetForDirectConnection()).toBe(false)
      expect(waitBeforeRetry(reconnect, onRetry, refused())).toBe(500)
    })

    for (const [name, trigger] of Object.entries(RESET_TRIGGERS)) {
      it(`${name} dials at once, and a repeat refusal takes the shortest slow wait`, () => {
        const { reconnect, onRetry } = refusedFor90s()
        waitBeforeRetry(reconnect, onRetry, refused())
        const before = onRetry.mock.calls.length
        trigger(reconnect)
        expect(onRetry.mock.calls.length).toBe(before + 1)
        expect(reconnect.deferral()).toBeNull()
        expect(waitBeforeRetry(reconnect, onRetry, refused())).toBe(75_000)
      })
    }
  })

  it('a failed spare dial still lets a credential refusal gate recovery', () => {
    const { reconnect } = controller()
    reconnect.registerFailure(
      new RelayOuterError(MOBILE_RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL, true),
      false,
      { spare: true }
    )
    expect(reconnect.blocksUntilFreshCredential()).toBe(true)
  })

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

  it('a reset during an in-flight dial makes its failure book the short wait', () => {
    const { reconnect, onRetry } = backedOff()
    // The dial that is in flight now; the supervisor's mutex swallows the reset's own retry.
    onRetry.mockClear()
    reconnect.restartBackoff()
    expect(waitBeforeRetry(reconnect, onRetry)).toBeLessThanOrEqual(10_000)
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
