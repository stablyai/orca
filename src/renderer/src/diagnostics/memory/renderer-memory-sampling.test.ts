import { describe, expect, it } from 'vitest'
import { summarizeEventTimingStall } from './renderer-memory-sampling'

describe('summarizeEventTimingStall', () => {
  it('returns null below 1000 ms and splits input, processing, and presentation delays at or above 1000 ms', () => {
    expect(
      summarizeEventTimingStall({
        name: 'keydown',
        duration: 999,
        startTime: 100,
        processingStart: 120,
        processingEnd: 150
      })
    ).toBeNull()

    expect(
      summarizeEventTimingStall({
        name: 'pointerdown',
        duration: 1450.4,
        startTime: 200,
        processingStart: 420,
        processingEnd: 600
      })
    ).toEqual({
      eventType: 'pointerdown',
      durationMs: 1450,
      inputDelayMs: 220,
      processingMs: 180,
      presentationDelayMs: 1050
    })
  })

  it('clamps negative or missing timestamps safely', () => {
    expect(
      summarizeEventTimingStall({
        name: 'click',
        duration: 1200,
        startTime: 500
      })
    ).toEqual({
      eventType: 'click',
      durationMs: 1200,
      inputDelayMs: 0,
      processingMs: 0,
      presentationDelayMs: 1200
    })
  })
})
