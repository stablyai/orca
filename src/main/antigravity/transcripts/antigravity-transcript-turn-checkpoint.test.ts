import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  restoreTranscriptCheckpoint,
  storeTranscriptCheckpoint,
  takeTranscriptCheckpoint
} from './antigravity-transcript-turn-checkpoint'

const IDLE_EVICT_MS = 5 * 60_000
const OVERSIZED_HEAP_BYTES = 32 * 1024 * 1024 + 1
const TEST_PATHS = ['/a.jsonl', '/b.jsonl', '/c.jsonl', '/d.jsonl', '/e.jsonl', '/big.jsonl']

function makeCheckpoint(tag: string, heapBytes = 0) {
  const anchor = Buffer.from(`${tag}\n`)
  return {
    state: {
      rawTurns: [],
      seenRecordIds: new Map(),
      retainedBytes: 0,
      heapBytes,
      rawBytes: anchor.byteLength,
      rawLines: 1
    },
    offset: anchor.byteLength,
    stamp: `1:${anchor.byteLength}`,
    fileId: `1:${tag.length}`,
    head: anchor,
    tail: anchor
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  for (const path of TEST_PATHS) {
    takeTranscriptCheckpoint(path)
  }
  vi.useRealTimers()
})

it('antigravity_transcript_checkpoint_evicts_after_idle_and_cancels_timer_when_taken', () => {
  const cpA = makeCheckpoint('alpha')
  const cpB = makeCheckpoint('beta')
  const cpC = makeCheckpoint('gamma')
  const cpD = makeCheckpoint('delta')
  const cpE = makeCheckpoint('epsilon')

  storeTranscriptCheckpoint('/a.jsonl', cpA)
  vi.advanceTimersByTime(4 * 60_000)

  // Restoring into a non-empty cache refreshes the shared idle window.
  restoreTranscriptCheckpoint('/b.jsonl', cpB)
  vi.advanceTimersByTime(4 * 60_000)

  // Taking one entry while another remains refreshes the idle window.
  expect(takeTranscriptCheckpoint('/a.jsonl')).toEqual(cpA)
  vi.advanceTimersByTime(4 * 60_000)
  expect(vi.getTimerCount()).toBe(1)

  vi.advanceTimersByTime(60_000)
  expect(takeTranscriptCheckpoint('/b.jsonl')).toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)

  storeTranscriptCheckpoint('/c.jsonl', cpC)
  vi.advanceTimersByTime(60_000)
  expect(takeTranscriptCheckpoint('/c.jsonl')).toEqual(cpC)
  expect(vi.getTimerCount()).toBe(0)

  storeTranscriptCheckpoint('/d.jsonl', cpD)
  vi.advanceTimersByTime(4 * 60_000)
  storeTranscriptCheckpoint('/e.jsonl', cpE)
  vi.advanceTimersByTime(4 * 60_000)
  expect(takeTranscriptCheckpoint('/d.jsonl')).toEqual(cpD)
  expect(takeTranscriptCheckpoint('/e.jsonl')).toEqual(cpE)
  expect(vi.getTimerCount()).toBe(0)

  // Verify idle eviction directly clears an untouched entry after the full 5 minute window.
  storeTranscriptCheckpoint('/a.jsonl', cpA)
  vi.advanceTimersByTime(IDLE_EVICT_MS)
  expect(takeTranscriptCheckpoint('/a.jsonl')).toBeUndefined()
})

it('does not refresh the checkpoint idle timer on a cache miss', () => {
  storeTranscriptCheckpoint('/a.jsonl', makeCheckpoint('alpha'))
  vi.advanceTimersByTime(4 * 60_000)

  expect(takeTranscriptCheckpoint('/missing.jsonl')).toBeUndefined()

  vi.advanceTimersByTime(60_000)
  expect(vi.getTimerCount()).toBe(0)
  expect(takeTranscriptCheckpoint('/a.jsonl')).toBeUndefined()
})

it('does not refresh the checkpoint idle timer when storing an oversized rejected entry', () => {
  storeTranscriptCheckpoint('/a.jsonl', makeCheckpoint('alpha'))
  vi.advanceTimersByTime(4 * 60_000)

  storeTranscriptCheckpoint('/big.jsonl', makeCheckpoint('big', OVERSIZED_HEAP_BYTES))

  vi.advanceTimersByTime(60_000)
  expect(vi.getTimerCount()).toBe(0)
  expect(takeTranscriptCheckpoint('/a.jsonl')).toBeUndefined()
})

it('does not refresh the checkpoint idle timer when restoring an already cached path', () => {
  storeTranscriptCheckpoint('/a.jsonl', makeCheckpoint('alpha'))
  vi.advanceTimersByTime(4 * 60_000)

  restoreTranscriptCheckpoint('/a.jsonl', makeCheckpoint('beta'))

  vi.advanceTimersByTime(60_000)
  expect(vi.getTimerCount()).toBe(0)
  expect(takeTranscriptCheckpoint('/a.jsonl')).toBeUndefined()
})

it('does not refresh the checkpoint idle timer when restoring an oversized rejected entry', () => {
  storeTranscriptCheckpoint('/a.jsonl', makeCheckpoint('alpha'))
  vi.advanceTimersByTime(4 * 60_000)

  restoreTranscriptCheckpoint('/big.jsonl', makeCheckpoint('big', OVERSIZED_HEAP_BYTES))

  vi.advanceTimersByTime(60_000)
  expect(vi.getTimerCount()).toBe(0)
  expect(takeTranscriptCheckpoint('/a.jsonl')).toBeUndefined()
})

it('unrefs the checkpoint idle eviction timer', () => {
  const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
  try {
    storeTranscriptCheckpoint('/a.jsonl', makeCheckpoint('alpha'))
    expect(setTimeoutSpy).toHaveBeenCalledTimes(1)
    expect(setTimeoutSpy.mock.results[0]?.value.hasRef()).toBe(false)

    takeTranscriptCheckpoint('/a.jsonl')
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    setTimeoutSpy.mockRestore()
  }
})
