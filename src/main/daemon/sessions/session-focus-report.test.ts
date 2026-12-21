import { expect, it } from 'vitest'
import { SessionFocusReport } from './session-focus-report'

it('only completes preparation for the current, successfully written focus gain', async () => {
  const report = new SessionFocusReport()
  const sent: string[] = []
  const write = (data: string) => sent.push(data)
  report.takeFocusLoss(1)
  const first = report.prepareInput(1, write)
  expect(report.prepareInput(1, write)).toBe(first)
  const superseded = expect(first).rejects.toThrow('terminal_focus_superseded')
  report.observeInput('\x1b[O', 1)
  await superseded

  const second = report.prepareInput(1, write)
  const departed = expect(second).rejects.toThrow('terminal_focus_superseded')
  expect(report.takeFocusLoss(1)).toBe('\x1b[O')
  await departed

  await expect(
    report.prepareInput(1, () => {
      throw new Error('closed master')
    })
  ).rejects.toThrow('closed master')
  const retry = report.prepareInput(1, write)
  expect(sent).toEqual(['\x1b[I', '\x1b[I', '\x1b[I'])
  let ready = false
  void retry?.then(() => {
    ready = true
  })
  await Promise.resolve()
  expect(ready).toBe(false)
  report.finishGain()
  await retry
  expect(ready).toBe(true)
  expect(report.prepareInput(1, write)).toBeUndefined()
})
