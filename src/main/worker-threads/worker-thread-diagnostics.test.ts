import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalReaderRunningRequest } from '../native-chat/agent-session-journal/sql-reader/journal-sql-reader-requests'
import { ReaderRequestAnnotator } from './reader-request-annotator'

function requestAt(
  startedAt: number,
  operation = 'point:observer',
  queued = 0
): JournalReaderRunningRequest {
  return {
    operation,
    chat: 'abcd1234',
    startedAt,
    queued,
    threadId: 7
  }
}

describe('ReaderRequestAnnotator', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('skips crash-reporter writes for fast reads that finish before the 1 s flush', () => {
    let now = 10_000
    const addExtraParameter = vi.fn()
    const removeExtraParameter = vi.fn()
    const annotator = new ReaderRequestAnnotator(
      { addExtraParameter, removeExtraParameter },
      () => now
    )

    for (let i = 0; i < 200; i += 1) {
      annotator.record(0, requestAt(now))
      now += 1
      annotator.record(0, null)
    }

    now += 500
    vi.advanceTimersByTime(500)
    expect(addExtraParameter).not.toHaveBeenCalled()
    expect(removeExtraParameter).not.toHaveBeenCalled()
    // Timer stopped when idle.
    expect(vi.getTimerCount()).toBe(0)
    annotator.dispose()
  })

  it('writes once a read crosses 500 ms and clears immediately on finish so no crash blames a finished read', () => {
    let now = 20_000
    const addExtraParameter = vi.fn()
    const removeExtraParameter = vi.fn()
    const annotator = new ReaderRequestAnnotator(
      { addExtraParameter, removeExtraParameter },
      () => now
    )

    annotator.record(1, requestAt(now, 'domain-history', 2))
    now += 499
    vi.advanceTimersByTime(499)
    expect(addExtraParameter).not.toHaveBeenCalled()

    now += 1
    vi.advanceTimersByTime(1)
    expect(addExtraParameter).toHaveBeenCalledTimes(1)
    expect(addExtraParameter.mock.calls[0]?.[0]).toBe('orca-reader-1')
    expect(addExtraParameter.mock.calls[0]?.[1]).toContain('domain-history chat=abcd1234 queued=2')

    // Read finishes at 600 ms -> cleared immediately so a crash at 601 ms never blames it, and timer stops.
    now += 100
    vi.advanceTimersByTime(100)
    annotator.record(1, null)
    expect(removeExtraParameter).toHaveBeenCalledTimes(1)
    expect(removeExtraParameter).toHaveBeenCalledWith('orca-reader-1')
    expect(vi.getTimerCount()).toBe(0)
    annotator.dispose()
  })

  it('re-arms an existing 1 s periodic timer so a second reader is still annotated at its 500 ms deadline', () => {
    let now = 40_000
    const addExtraParameter = vi.fn()
    const removeExtraParameter = vi.fn()
    const annotator = new ReaderRequestAnnotator(
      { addExtraParameter, removeExtraParameter },
      () => now
    )

    // Reader 0 stays active through the 500 ms slow write and the 1,000 ms periodic tick (arming next tick at +2,000 ms).
    annotator.record(0, requestAt(now, 'domain-history', 1))
    now += 500
    vi.advanceTimersByTime(500)
    expect(addExtraParameter).toHaveBeenCalledTimes(1)
    expect(addExtraParameter.mock.calls[0]?.[0]).toBe('orca-reader-0')

    now += 500
    vi.advanceTimersByTime(500)
    expect(addExtraParameter).toHaveBeenCalledTimes(1)

    // Reader 1 starts at +1,001 ms; its 500 ms deadline (+1,501 ms) is earlier than the +2,000 ms periodic tick.
    now += 1
    vi.advanceTimersByTime(1)
    annotator.record(1, requestAt(now, 'point:outline', 3))

    now += 499
    vi.advanceTimersByTime(499)
    expect(addExtraParameter).toHaveBeenCalledTimes(1)

    now += 1
    vi.advanceTimersByTime(1)
    expect(addExtraParameter).toHaveBeenCalledTimes(2)
    expect(addExtraParameter.mock.calls[1]?.[0]).toBe('orca-reader-1')
    expect(addExtraParameter.mock.calls[1]?.[1]).toContain('point:outline chat=abcd1234 queued=3')

    // Finishing reader 1 at +1,750 ms clears its annotation immediately while reader 0 stays attributed.
    now += 249
    vi.advanceTimersByTime(249)
    annotator.record(1, null)
    expect(removeExtraParameter).toHaveBeenCalledTimes(1)
    expect(removeExtraParameter).toHaveBeenCalledWith('orca-reader-1')

    annotator.record(0, null)
    expect(removeExtraParameter).toHaveBeenCalledTimes(2)
    expect(removeExtraParameter).toHaveBeenCalledWith('orca-reader-0')
    expect(vi.getTimerCount()).toBe(0)
    annotator.dispose()
  })

  it('flushes active fast reads at most once per 1 s periodic timer under sustained load', () => {
    let now = 30_000
    const addExtraParameter = vi.fn()
    const removeExtraParameter = vi.fn()
    const annotator = new ReaderRequestAnnotator(
      { addExtraParameter, removeExtraParameter },
      () => now
    )

    for (let step = 0; step < 10; step += 1) {
      annotator.record(0, requestAt(now, `point:op-${step}`))
      now += 100
      vi.advanceTimersByTime(100)
    }

    expect(addExtraParameter).toHaveBeenCalledTimes(1)
    expect(addExtraParameter.mock.calls[0]?.[1]).toContain('point:op-9')
    annotator.dispose()
  })
})
