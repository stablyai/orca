import { expect, it } from 'vitest'
import { createEventLoopStallSummary, type EventLoopStallWindow } from './event-loop-stall-summary'

const options = { tickMs: 500, windowMs: 3_000, reportableMaxGapMs: 100, maxCountedGapMs: 60_000 }

it('waits for late suspend events before publishing a gap or attributing it to a request', () => {
  let lastSuspendAtMs: number | null = null
  const reports: EventLoopStallWindow[] = []
  const summary = createEventLoopStallSummary(
    0,
    {
      ...options,
      immediateReportGapMs: 2_000,
      power: {
        suspendCount: () => Number(lastSuspendAtMs !== null),
        timestamps: () => ({ lastSuspendAtMs, lastResumeAtMs: null })
      }
    },
    (window) => reports.push(window)
  )
  summary.tick(3_000)
  expect(reports).toHaveLength(0)
  expect(summary.overlap(2_700, 3_000)).toEqual({ 'rpc.loop_gap_unknown_ms': 300 })
  lastSuspendAtMs = 3_010
  summary.tick(3_500)
  expect(reports[0]).toMatchObject({ maxGapSleepOverlap: true, suspendsSinceLastTick: 1 })
  expect(summary.overlap(0, 3_500)).toEqual({})

  lastSuspendAtMs = null
  summary.tick(6_500)
  summary.flush(6_549)
  expect(reports[1].maxGapSleepOverlap).toBe('unknown')
})

it('uses the same idle deadline and elapsed sleep cutoff after resume', () => {
  const summary = createEventLoopStallSummary(
    0,
    { ...options, idle: { afterMs: 500, tickMs: 2_000 } },
    () => {}
  )
  summary.tick(500)
  summary.pause()
  summary.resume(10_000)
  expect(summary.overlap(10_000, 11_500)).toEqual({})
  summary.tick(12_000)
  summary.tick(72_100)
  expect(summary.overlap(10_000, 72_100)).toEqual({})
})
