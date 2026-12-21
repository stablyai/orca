import { describe, expect, it, vi } from 'vitest'
import { SessionFocusReport } from './session-focus-report'

const FOCUS_IN = '\x1b[I'
const FOCUS_OUT = '\x1b[O'

function makeReport(): { report: SessionFocusReport; events: string[] } {
  const events: string[] = []
  const report = new SessionFocusReport()
  report.attach(
    (sent) => events.push(`report:${sent}`),
    (bytes) => events.push(`flush:${bytes}`)
  )
  return { report, events }
}

describe('SessionFocusReport focus claim', () => {
  it('emits focus-in and holds driving bytes until the program next outputs', () => {
    const { report, events } = makeReport()
    report.observeInput(`text${FOCUS_OUT}`, 1)
    expect(report.writeOrHold('a', true, 1)).toBe(true)
    expect(events).toEqual([`report:${FOCUS_IN}`])
    expect(report.writeOrHold('b', true, 1)).toBe(true)
    expect(events).toEqual([`report:${FOCUS_IN}`])
    report.releaseHeldOnOutput()
    expect(events).toEqual([`report:${FOCUS_IN}`, 'flush:a', 'flush:b'])
    // A later write passes straight through: focus was already claimed.
    expect(report.writeOrHold('c', true, 1)).toBe(false)
  })

  it('passes bytes through when unarmed, already focused, or not claiming', () => {
    const { report, events } = makeReport()
    expect(report.writeOrHold('a', true, null)).toBe(false)
    expect(report.writeOrHold('a', true, 1)).toBe(false)
    report.observeInput(FOCUS_OUT, 1)
    expect(report.writeOrHold('a', false, 1)).toBe(false)
    expect(events).toEqual([])
    // The pending focus-out survives a non-claiming write.
    expect(report.writeOrHold('a', true, 1)).toBe(true)
    expect(events).toEqual([`report:${FOCUS_IN}`])
  })

  it('does not claim for a mismatched arming', () => {
    const { report, events } = makeReport()
    report.observeInput(FOCUS_OUT, 1)
    expect(report.writeOrHold('a', true, 2)).toBe(false)
    expect(events).toEqual([])
  })

  it('defers a departure focus-out until after the held bytes flush', () => {
    const { report, events } = makeReport()
    report.observeInput(FOCUS_OUT, 1)
    expect(report.writeOrHold('a', true, 1)).toBe(true)
    expect(report.takeFocusLoss(1)).toBeNull()
    expect(report.writeOrHold('b', true, 1)).toBe(true)
    report.releaseHeldOnOutput()
    expect(events).toEqual([`report:${FOCUS_IN}`, 'flush:a', 'flush:b', `report:${FOCUS_OUT}`])
    expect(report.takeFocusLoss(1)).toBeNull()
  })

  it('flushHeldBytes delivers held bytes immediately and cancels the cap', () => {
    vi.useFakeTimers()
    try {
      const { report, events } = makeReport()
      report.observeInput(FOCUS_OUT, 1)
      expect(report.writeOrHold('a', true, 1)).toBe(true)
      report.flushHeldBytes()
      expect(events).toEqual([`report:${FOCUS_IN}`, 'flush:a'])
      vi.advanceTimersByTime(1000)
      expect(events).toEqual([`report:${FOCUS_IN}`, 'flush:a'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('releases held bytes when the fallback cap expires without program output', () => {
    vi.useFakeTimers()
    try {
      const { report, events } = makeReport()
      report.observeInput(FOCUS_OUT, 1)
      expect(report.writeOrHold('a', true, 1)).toBe(true)
      vi.advanceTimersByTime(499)
      expect(events).toEqual([`report:${FOCUS_IN}`])
      vi.advanceTimersByTime(1)
      expect(events).toEqual([`report:${FOCUS_IN}`, 'flush:a'])
      report.releaseHeldOnOutput()
      expect(events).toEqual([`report:${FOCUS_IN}`, 'flush:a'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('drops held bytes and cancels the cap when cleared', () => {
    vi.useFakeTimers()
    try {
      const { report, events } = makeReport()
      report.observeInput(FOCUS_OUT, 1)
      expect(report.writeOrHold('a', true, 1)).toBe(true)
      report.clearHeld()
      vi.advanceTimersByTime(1000)
      report.releaseHeldOnOutput()
      expect(events).toEqual([`report:${FOCUS_IN}`])
    } finally {
      vi.useRealTimers()
    }
  })

  it('flushes an existing hold before an explicit opt-out write', () => {
    const { report, events } = makeReport()
    report.observeInput(FOCUS_OUT, 1)
    expect(report.writeOrHold('a', true, 1)).toBe(true)
    // An opt-out (guarded) write flushes the hold first, then dispatches itself.
    expect(report.writeOrHold('choice', false, 1)).toBe(false)
    expect(events).toEqual([`report:${FOCUS_IN}`, 'flush:a'])
    // An unstamped write instead queues behind a hold, preserving order.
    expect(report.writeOrHold('b', true, 1)).toBe(false)
    expect(report.writeOrHold('c', undefined, 1)).toBe(false)
    expect(events).toEqual([`report:${FOCUS_IN}`, 'flush:a'])
  })

  it('cancels a deferred focus-out when newer input already carries focus-in', () => {
    const { report, events } = makeReport()
    report.observeInput(FOCUS_OUT, 1)
    expect(report.writeOrHold('a', true, 1)).toBe(true)
    expect(report.takeFocusLoss(1)).toBeNull()
    report.observeInput(`x${FOCUS_IN}`, 1)
    expect(report.writeOrHold(`x${FOCUS_IN}`, undefined, 1)).toBe(true)
    report.releaseHeldOnOutput()
    expect(events).toEqual([`report:${FOCUS_IN}`, 'flush:a', `flush:x${FOCUS_IN}`])
  })

  it('bounds held batches to chunk-sized backend writes', () => {
    const { report, events } = makeReport()
    report.observeInput(FOCUS_OUT, 1)
    const oversized = 'a'.repeat(1024 * 1024 + 1)
    expect(report.writeOrHold(oversized, true, 1)).toBe(true)
    const flushed = events.filter((event) => event.startsWith('flush:'))
    expect(events[0]).toBe(`report:${FOCUS_IN}`)
    expect(flushed.length).toBeGreaterThan(1)
    expect(flushed.every((event) => event.length - 'flush:'.length <= 16 * 1024)).toBe(true)
    expect(flushed.reduce((total, event) => total + event.length - 'flush:'.length, 0)).toBe(
      oversized.length
    )
  })

  it('re-arms the loss/claim cycle after a release', () => {
    const { report, events } = makeReport()
    report.observeInput(FOCUS_OUT, 1)
    expect(report.writeOrHold('a', true, 1)).toBe(true)
    report.releaseHeldOnOutput()
    expect(report.takeFocusLoss(1)).toBe(FOCUS_OUT)
    expect(report.takeFocusLoss(1)).toBeNull()
    expect(report.writeOrHold('b', true, 1)).toBe(true)
    expect(events).toEqual([`report:${FOCUS_IN}`, 'flush:a', `report:${FOCUS_IN}`])
  })
})
