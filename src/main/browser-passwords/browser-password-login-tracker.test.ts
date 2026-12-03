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

  it('hears failed when the same form stays up for 6 s', () => {
    const t = setup()
    t.listen()
    t.tracker.submitted(ORIGIN, capture)
    t.fire(6000)
    expect(t.outcomes).toEqual(['failed'])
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
    expect(t.outcomes).toEqual(['failed'])
  })
})
