import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createEventLoopStallSummary,
  flushEventLoopStallProbe,
  maxEventLoopGapBetween,
  startEventLoopDelayProbe
} from './event-loop-delay-probe'
import { setActiveSink } from '../observability/tracer'

type SpanRecord = {
  name: string
  attributes: Record<string, unknown>
}

function isSpanRecord(value: unknown): value is SpanRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    'name' in value &&
    typeof value.name === 'string' &&
    'attributes' in value &&
    typeof value.attributes === 'object' &&
    value.attributes !== null
  )
}

function captureSpans(): SpanRecord[] {
  const spans: SpanRecord[] = []
  setActiveSink({
    push(record: unknown) {
      if (isSpanRecord(record)) {
        spans.push(record)
      }
    },
    flush() {},
    close() {}
  })
  return spans
}

afterEach(() => {
  flushEventLoopStallProbe()
  setActiveSink(null)
  vi.restoreAllMocks()
})

describe('event-loop-delay-probe stall flushing and orcad reporting', () => {
  it('flushes immediately when a >= 2s gap ends and on orderly shutdown, while staying quiet with no stall', () => {
    const reported: { maxGapMs: number; windowMs: number }[] = []
    const summary = createEventLoopStallSummary(
      1_000,
      {
        tickMs: 500,
        windowMs: 60_000,
        reportableMaxGapMs: 100,
        immediateReportGapMs: 2_000,
        maxCountedGapMs: 60_000
      },
      (window) => reported.push({ maxGapMs: window.maxGapMs, windowMs: window.windowMs }),
      1_000
    )

    // Quiet flush emits nothing.
    summary.tick(1_500, 1, 1_500)
    summary.flush(1_700, 1, 1_700)
    expect(reported).toHaveLength(0)

    // A 2,400 ms gap reports immediately without waiting for the 60 s window.
    summary.tick(4_600, 2_000, 4_600)
    expect(reported).toHaveLength(1)
    expect(reported[0]?.maxGapMs).toBe(2_400)
    expect(reported[0]?.windowMs).toBeLessThan(60_000)

    // A 400 ms stall waits in the window until orderly shutdown flushes it.
    summary.tick(5_500, 2_100, 5_500)
    expect(reported).toHaveLength(1)
    summary.flush(5_700, 2_100, 5_700)
    expect(reported).toHaveLength(2)
    expect(reported[1]?.maxGapMs).toBe(400)
  })

  it('records orcad eventLoop.stalls on shutdown and sees overdue pending gaps before the tick fires', () => {
    const spans = captureSpans()
    let now = 10_000
    vi.spyOn(performance, 'now').mockImplementation(() => now)

    startEventLoopDelayProbe('orcad', '/tmp/unused-probe-dir', {})
    // Probe expects its first tick at 10_500; advance to 12_900 before the timer fires.
    now = 12_900
    expect(maxEventLoopGapBetween(10_400, 12_900, now)).toBe(2_400)

    flushEventLoopStallProbe()
    const stall = spans.find((s) => s.name === 'eventLoop.stalls')
    expect(stall).toBeDefined()
    expect(stall?.attributes['eventLoop.process']).toBe('orcad')
    expect(stall?.attributes['eventLoop.maxGapMs']).toBe(2_400)
  })
})
