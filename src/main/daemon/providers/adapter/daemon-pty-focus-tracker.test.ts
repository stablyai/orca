import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, describe, expect, it } from 'vitest'
import { DaemonPtyFocusTracker } from './daemon-pty-focus-tracker'

let stop: (() => Promise<void>) | undefined
afterEach(async () => {
  await stop?.()
  stop = undefined
})

describe('daemon PTY focus-preparation tracking', () => {
  it('fences stale preparation completions across concurrent blur, reset, and session reuse', () => {
    const tracker = new DaemonPtyFocusTracker()

    // Concurrent blur invalidates an in-flight preparation so it cannot mark the session clean.
    const inflight = tracker.beginPreparation('pty-1')
    tracker.observeWrite('pty-1', '\x1b[O')
    tracker.finishPreparation('pty-1', inflight, true)
    expect(tracker.isClean('pty-1')).toBe(false)

    // Overlapping preparations keep the session dirty until the last in-flight preparation settles.
    const prepA = tracker.beginPreparation('pty-1')
    const prepB = tracker.beginPreparation('pty-1')
    tracker.finishPreparation('pty-1', prepA, true)
    expect(tracker.isClean('pty-1')).toBe(false)
    tracker.finishPreparation('pty-1', prepB, true)
    expect(tracker.isClean('pty-1')).toBe(true)

    // Releasing a captured epoch prevents a later markClean from promoting it.
    tracker.invalidate('pty-1')
    const released = tracker.captureEpoch('pty-1')
    tracker.releaseEpoch('pty-1', released)
    tracker.markClean('pty-1', released)
    expect(tracker.isClean('pty-1')).toBe(false)

    // Focus-in write while a preparation is in flight must not skip awaiting that preparation.
    const active = tracker.beginPreparation('pty-1')
    const focusIn = tracker.observeWrite('pty-1', '\x1b[I')
    expect(focusIn).toBeDefined()
    tracker.markClean('pty-1', focusIn!)
    expect(tracker.isClean('pty-1')).toBe(false)
    tracker.finishPreparation('pty-1', active, true)
    expect(tracker.isClean('pty-1')).toBe(true)

    // Forgetting and reusing an ID isolates the replacement session from the old preparation token.
    const oldPrep = tracker.beginPreparation('pty-1')
    tracker.forget('pty-1')
    const newPrep = tracker.beginPreparation('pty-1')
    tracker.finishPreparation('pty-1', oldPrep, true)
    expect(tracker.isClean('pty-1')).toBe(false)
    const newFocusIn = tracker.observeWrite('pty-1', '\x1b[I')
    tracker.markClean('pty-1', newFocusIn!)
    // Still blocked because newPrep is in flight (oldPrep must not have decremented newPrep's count).
    expect(tracker.isClean('pty-1')).toBe(false)
    tracker.finishPreparation('pty-1', newPrep, true)
    expect(tracker.isClean('pty-1')).toBe(true)

    // Connection reset invalidates every clean session and any prior token.
    const beforeReset = tracker.captureEpoch('pty-1')
    tracker.reset()
    expect(tracker.isClean('pty-1')).toBe(false)
    tracker.markClean('pty-1', beforeReset)
    expect(tracker.isClean('pty-1')).toBe(false)
  })
})
