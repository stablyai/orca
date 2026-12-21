import { describe, expect, it } from 'vitest'
import { SessionFocusReport } from './session-focus-report'

const FOCUS_IN = '\x1b[I'
const FOCUS_OUT = '\x1b[O'

describe('SessionFocusReport focus gain', () => {
  it('reports focus-in once after a focus-out arming', () => {
    const report = new SessionFocusReport()
    report.observeInput(`text${FOCUS_OUT}`, 1)
    expect(report.takeFocusGain(1)).toBe(FOCUS_IN)
    expect(report.takeFocusGain(1)).toBeNull()
  })

  it('reports nothing when the program never heard focus-out', () => {
    const report = new SessionFocusReport()
    expect(report.takeFocusGain(1)).toBeNull()
    report.observeInput('plain text', 1)
    expect(report.takeFocusGain(1)).toBeNull()
  })

  it('does not consume the focus-out while unarmed or armed differently', () => {
    const report = new SessionFocusReport()
    report.observeInput(FOCUS_OUT, 1)
    expect(report.takeFocusGain(null)).toBeNull()
    expect(report.takeFocusGain(2)).toBeNull()
    expect(report.takeFocusGain(1)).toBe(FOCUS_IN)
  })

  it('stays silent when focus-in already followed focus-out in the input', () => {
    const report = new SessionFocusReport()
    report.observeInput(`${FOCUS_OUT}text${FOCUS_IN}`, 1)
    expect(report.takeFocusGain(1)).toBeNull()
  })

  it('carries the focus-out state across a handover snapshot', () => {
    const report = new SessionFocusReport()
    expect(report.snapshotFocusOutArming()).toBeNull()
    report.observeInput(FOCUS_OUT, 1)
    expect(report.snapshotFocusOutArming()).toBe(1)

    const restored = new SessionFocusReport()
    restored.restoreFocusOutArming(report.snapshotFocusOutArming())
    expect(restored.takeFocusGain(1)).toBe(FOCUS_IN)

    restored.restoreFocusOutArming(null)
    expect(restored.takeFocusGain(1)).toBeNull()
  })

  it('re-arms the loss/gain cycle after a gain', () => {
    const report = new SessionFocusReport()
    report.observeInput(FOCUS_OUT, 1)
    expect(report.takeFocusGain(1)).toBe(FOCUS_IN)
    expect(report.takeFocusLoss(1)).toBe(FOCUS_OUT)
    expect(report.takeFocusGain(1)).toBe(FOCUS_IN)
  })
})
