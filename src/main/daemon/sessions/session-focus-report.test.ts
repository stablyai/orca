import { describe, expect, it, vi } from 'vitest'
import { SessionFocusReport } from './session-focus-report'

describe('focus recovery', () => {
  it('shares a redraw barrier for one loss without retaining input, and re-arms after another loss', async () => {
    const report = new SessionFocusReport()
    const sent: string[] = []
    const write = (data: string) => sent.push(data)
    expect(report.prepareInput(null, write)).toBeUndefined()
    expect(report.prepareInput(1, write)).toBeUndefined()
    expect(report.takeFocusLoss(1)).toBe('\x1b[O')
    expect(report.prepareInput(2, write)).toBeUndefined()
    const first = report.prepareInput(1, write)
    expect(report.prepareInput(1, write)).toBe(first)
    let ready = false
    void first?.then(() => {
      ready = true
    })
    await Promise.resolve()
    expect(ready).toBe(false)
    expect(sent).toEqual(['\x1b[I'])
    report.finishGain()
    await first
    expect(ready).toBe(true)
    expect(report.prepareInput(1, write)).toBeUndefined()
    report.observeInput('\x1b[O', 1)
    const second = report.prepareInput(1, write)
    expect(sent).toEqual(['\x1b[I', '\x1b[I'])
    report.finishGain()
    await second
  })

  it('releases a silent program at the fallback cap and cancels the timer on teardown', async () => {
    vi.useFakeTimers()
    try {
      const report = new SessionFocusReport()
      report.takeFocusLoss(1)
      const first = report.prepareInput(1, () => {})
      let ready = false
      void first?.then(() => {
        ready = true
      })
      await vi.runAllTimersAsync()
      expect(ready).toBe(true)
      report.takeFocusLoss(1)
      const second = report.prepareInput(1, () => {})
      report.finishGain()
      await second
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
