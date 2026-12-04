import { describe, expect, it, vi } from 'vitest'
import type { BrowserPasswordGuestCapture } from '../../shared/browser/passwords/browser-passwords-types'
import {
  BrowserPasswordLoginTracker,
  type BrowserPasswordLoginOutcome
} from './browser-password-login-tracker'

const ORIGIN = 'https://login.example.test'
const capture: BrowserPasswordGuestCapture = {
  formSignature: 'form-1',
  kind: 'login',
  usernameFieldName: 'user',
  passwordFieldName: 'pass',
  action: 'https://login.example.test/session',
  username: 'alice',
  password: 'made-up-test-value',
  newPassword: null
}

function setup() {
  const timers: { delayMs: number; run: () => void; cancelled: boolean }[] = []
  const onLoginSucceeded = vi.fn()
  const tracker = new BrowserPasswordLoginTracker({
    onLoginSucceeded,
    now: () => 0,
    schedule: (delayMs, run) => {
      const timer = { delayMs, run, cancelled: false }
      timers.push(timer)
      return () => {
        timer.cancelled = true
      }
    }
  })
  const fire = (delayMs: number) => {
    for (const timer of timers.filter((t) => t.delayMs === delayMs && !t.cancelled)) {
      timer.cancelled = true
      timer.run()
    }
  }
  const outcomes: BrowserPasswordLoginOutcome[] = []
  return {
    tracker,
    fire,
    outcomes,
    onLoginSucceeded,
    listen: () => tracker.awaitNextAttemptOutcome((o) => outcomes.push(o))
  }
}

describe('BrowserPasswordLoginTracker outcome listener', () => {
  it('hears succeeded when the next page settles without the form', () => {
    const t = setup()
    t.listen()
    t.tracker.submitted(ORIGIN, capture)
    t.tracker.navigationStarted(true)
    t.tracker.navigated(200)
    t.tracker.documentReady()
    t.fire(2500)
    expect(t.outcomes).toEqual(['succeeded'])
    expect(t.onLoginSucceeded).toHaveBeenCalledTimes(1)
  })

  it('hears unconfirmed, not failed, when the same form stays up for 6 s', () => {
    const t = setup()
    t.listen()
    t.tracker.submitted(ORIGIN, capture)
    t.fire(6000)
    expect(t.outcomes).toEqual(['unconfirmed'])
    expect(t.onLoginSucceeded).not.toHaveBeenCalled()
  })

  it('hears failed when the form comes back on the next page', () => {
    const t = setup()
    t.listen()
    t.tracker.submitted(ORIGIN, capture)
    t.tracker.navigationStarted(true)
    t.tracker.navigated(200)
    t.tracker.documentReady()
    t.tracker.pageForms([capture])
    expect(t.outcomes).toEqual(['failed'])
  })

  it('hears failed on an HTTP error', () => {
    const t = setup()
    t.listen()
    t.tracker.submitted(ORIGIN, capture)
    t.tracker.navigationStarted(true)
    t.tracker.navigated(401)
    expect(t.outcomes).toEqual(['failed'])
  })

  it('hears abandoned when a newer submit replaces the attempt or the tab goes elsewhere', () => {
    const t = setup()
    t.listen()
    t.tracker.submitted(ORIGIN, capture)
    t.tracker.submitted(ORIGIN, capture)
    expect(t.outcomes).toEqual(['abandoned'])
    t.listen()
    t.tracker.submitted(ORIGIN, capture)
    t.tracker.navigationStarted(false)
    t.tracker.navigationStarted(false)
    expect(t.outcomes).toEqual(['abandoned', 'abandoned'])
  })

  it('hears only once, and not after cancel', () => {
    const t = setup()
    const cancel = t.listen()
    cancel()
    t.tracker.submitted(ORIGIN, capture)
    t.fire(6000)
    expect(t.outcomes).toEqual([])
    t.listen()
    t.tracker.submitted(ORIGIN, capture)
    t.fire(6000)
    t.tracker.submitted(ORIGIN, capture)
    t.fire(6000)
    expect(t.outcomes).toEqual(['unconfirmed'])
  })

  it('keeps a second registration of the same function when the first is cancelled', () => {
    const t = setup()
    const hear = (outcome: BrowserPasswordLoginOutcome) => t.outcomes.push(outcome)
    const cancelFirst = t.tracker.awaitNextAttemptOutcome(hear)
    t.tracker.awaitNextAttemptOutcome(hear)
    cancelFirst()
    t.tracker.submitted(ORIGIN, capture)
    t.fire(6000)
    expect(t.outcomes).toEqual(['unconfirmed'])
  })

  it('tells a replaced attempt once, even when its listener calls back in', () => {
    const t = setup()
    t.tracker.awaitNextAttemptOutcome((outcome) => {
      t.outcomes.push(outcome)
      t.tracker.dispose()
    })
    t.tracker.submitted(ORIGIN, capture)
    t.tracker.submitted(ORIGIN, capture)
    expect(t.outcomes).toEqual(['abandoned'])
  })

  it("keeps the new attempt timed when the replaced attempt's listener throws", () => {
    const t = setup()
    t.tracker.awaitNextAttemptOutcome(() => {
      throw new Error('listener broke')
    })
    t.tracker.submitted(ORIGIN, capture)
    t.listen()
    expect(() => t.tracker.submitted(ORIGIN, capture)).toThrow('listener broke')
    t.fire(6000)
    expect(t.outcomes).toEqual(['unconfirmed'])
  })

  it("keeps the settle timer a replaced attempt's listener started by moving the page on", () => {
    const t = setup()
    const replaced: BrowserPasswordLoginOutcome[] = []
    t.tracker.awaitNextAttemptOutcome((outcome) => {
      replaced.push(outcome)
      t.tracker.navigationStarted(true)
      t.tracker.documentReady()
    })
    t.tracker.submitted(ORIGIN, capture)
    t.listen()
    t.tracker.submitted(ORIGIN, capture)
    t.fire(2500)
    expect(replaced).toEqual(['abandoned'])
    expect(t.outcomes).toEqual(['succeeded'])
  })

  it('forgets the waiting listener, typed login and username on dispose, even when one throws', () => {
    const t = setup()
    t.tracker.submitted(ORIGIN, { ...capture, password: null })
    t.tracker.awaitNextAttemptOutcome(() => {
      throw new Error('listener broke')
    })
    t.tracker.submitted(ORIGIN, capture)
    t.listen()
    t.tracker.typed(ORIGIN, capture)
    expect(() => t.tracker.dispose()).toThrow('listener broke')
    t.tracker.navigationStarted(true)
    t.tracker.submitted(ORIGIN, { ...capture, username: '' })
    t.tracker.formGone(capture.formSignature)
    expect(t.outcomes).toEqual([])
    expect(t.onLoginSucceeded).toHaveBeenCalledWith(expect.objectContaining({ username: null }))
  })

  it('drops an attempt a listener starts while dispose tells it abandoned, even when it throws', () => {
    for (const throws of [false, true]) {
      const t = setup()
      const later: BrowserPasswordLoginOutcome[] = []
      t.tracker.awaitNextAttemptOutcome((outcome) => {
        t.outcomes.push(outcome)
        t.tracker.awaitNextAttemptOutcome((next) => later.push(next))
        t.tracker.submitted(ORIGIN, capture)
        if (throws) {
          throw new Error('listener broke')
        }
      })
      t.tracker.submitted(ORIGIN, capture)
      if (throws) {
        expect(() => t.tracker.dispose()).toThrow('listener broke')
      } else {
        t.tracker.dispose()
      }
      t.fire(6000)
      t.tracker.formGone(capture.formSignature)
      expect(t.outcomes).toEqual(['abandoned'])
      expect(later).toEqual([])
      expect(t.onLoginSucceeded).not.toHaveBeenCalled()
    }
  })

  it('leaves a listener for its own submit when a login typed before it navigates away', () => {
    const t = setup()
    t.tracker.typed(ORIGIN, capture)
    t.listen()
    // A page script navigates with the earlier login before the caller's submit.
    t.tracker.navigationStarted(true)
    t.tracker.documentReady()
    t.fire(2500)
    expect(t.onLoginSucceeded).toHaveBeenCalledTimes(1)
    expect(t.outcomes).toEqual([])
    t.tracker.submitted(ORIGIN, capture)
    t.fire(6000)
    expect(t.outcomes).toEqual(['unconfirmed'])
  })

  it('hears a login typed after it registered that navigates with no submit signal', () => {
    const t = setup()
    t.listen()
    t.tracker.typed(ORIGIN, capture)
    t.tracker.navigationStarted(true)
    t.tracker.documentReady()
    t.fire(2500)
    expect(t.outcomes).toEqual(['succeeded'])
  })

  it('offers to save a login whose listener throws', () => {
    const t = setup()
    t.tracker.awaitNextAttemptOutcome(() => {
      throw new Error('listener broke')
    })
    t.tracker.submitted(ORIGIN, capture)
    expect(() => t.tracker.formGone(capture.formSignature)).toThrow('listener broke')
    expect(t.onLoginSucceeded).toHaveBeenCalledTimes(1)
  })
})
