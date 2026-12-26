import { describe, expect, it } from 'vitest'
import { createCachedRangeReader } from './mobile-media-range-cache'
import {
  appendWithQuotaEviction,
  createSegmentScanCursor,
  keyframeAlignedEvictEnd
} from './mobile-media-source-buffer'
import type { Mp4Segment } from '../../../../src/shared/file-preview/mp4/mp4-movie-parser'

describe('createCachedRangeReader', () => {
  it('reuses cached chunks, deduplicates concurrent reads, and caps in-flight concurrency at 2', async () => {
    const file = new Uint8Array(600)
    for (let i = 0; i < file.length; i += 1) {
      file[i] = i & 0xff
    }
    let inFlight = 0
    let maxInFlight = 0
    const fetchedOffsets: number[] = []
    const pending: (() => void)[] = []
    const reader = createCachedRangeReader(
      (offset, length) => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        fetchedOffsets.push(offset)
        return new Promise<Uint8Array>((resolve) => {
          pending.push(() => {
            inFlight -= 1
            resolve(file.subarray(offset, offset + length))
          })
        })
      },
      file.length,
      100,
      file.subarray(0, 100)
    )
    const signal = new AbortController().signal
    expect(await reader.readRange(10, 20, signal)).toEqual(file.subarray(10, 30))
    expect(fetchedOffsets).toEqual([])

    const spanPromise = reader.readRange(120, 450, signal)
    while (fetchedOffsets.length < 5 || pending.length > 0) {
      await Promise.resolve()
      const next = pending.shift()
      if (next) {
        next()
      }
    }
    const span = await spanPromise
    expect(span).toEqual(file.subarray(120, 570))
    expect(maxInFlight).toBe(2)
    expect(fetchedOffsets).toHaveLength(5)

    expect(await reader.readRange(250, 100, signal)).toEqual(file.subarray(250, 350))
    expect(fetchedOffsets).toHaveLength(5)
  })

  it('ignores short initialChunk0 and never repopulates cache after clear()', async () => {
    let resolvePending!: (bytes: Uint8Array) => void
    let calls = 0
    const reader = createCachedRangeReader(
      () => {
        calls += 1
        if (calls === 1) {
          return new Promise<Uint8Array>((resolve) => {
            resolvePending = resolve
          })
        }
        return Promise.resolve(new Uint8Array(100).fill(9))
      },
      500,
      100,
      new Uint8Array(50) // short non-EOF chunk0 must be ignored
    )
    const signal = new AbortController().signal
    const first = reader.readRange(0, 10, signal)
    expect(calls).toBe(1)
    reader.clear()
    resolvePending(new Uint8Array(100).fill(1))
    await first
    // Late settlement from before clear() must not populate cache; next read must re-fetch.
    expect(await reader.readRange(0, 4, signal)).toEqual(new Uint8Array([9, 9, 9, 9]))
    expect(calls).toBe(2)
  })

  it('never poisons a fresh seek read with an aborted in-flight fetch for the same chunk', async () => {
    let rejectFirst!: (error: Error) => void
    let calls = 0
    const reader = createCachedRangeReader(
      (_offset, _length, signal) => {
        calls += 1
        if (calls === 1) {
          return new Promise<Uint8Array>((_resolve, reject) => {
            rejectFirst = reject
          })
        }
        expect(signal.aborted).toBe(false)
        return Promise.resolve(new Uint8Array(100).fill(7))
      },
      500,
      100
    )
    const oldAbort = new AbortController()
    const stale = reader.readRange(100, 10, oldAbort.signal)
    oldAbort.abort()
    const freshAbort = new AbortController()
    const fresh = reader.readRange(100, 10, freshAbort.signal)
    rejectFirst(new Error('Media download cancelled.'))
    await expect(stale).rejects.toThrow('Media download cancelled.')
    expect(await fresh).toEqual(new Uint8Array(10).fill(7))
    expect(calls).toBe(2)
  })

  it('rejects incomplete chunks without caching them', async () => {
    let calls = 0
    const reader = createCachedRangeReader(
      async () => {
        calls += 1
        return calls === 1 ? new Uint8Array(90) : new Uint8Array(100).fill(5)
      },
      200,
      100
    )
    const signal = new AbortController().signal
    await expect(reader.readRange(0, 100, signal)).rejects.toThrow(
      'Incomplete media chunk received.'
    )
    expect(await reader.readRange(0, 4, signal)).toEqual(new Uint8Array([5, 5, 5, 5]))
    expect(calls).toBe(2)
  })
})

const makeSeg = (
  index: number,
  kf: number,
  startSec: number,
  endSec: number,
  videoStart: number,
  videoEnd: number
): Mp4Segment => ({
  index,
  keyframeSegmentIndex: kf,
  startsWithKeyframe: index === kf,
  startSec,
  endSec,
  videoStart,
  videoEnd,
  audioStart: 0,
  audioEnd: 0
})

describe('mobile-media-source-buffer invariants', () => {
  it('never evicts the playhead GOP when keyframes are far apart', () => {
    const longGop = [0, 1, 2, 3, 4, 5, 6].map((i) =>
      makeSeg(
        i,
        i < 5 ? 0 : 5,
        i < 5 ? i * 3.34 : 16.7 + (i - 5) * 3.34,
        i < 5 ? (i + 1) * 3.34 : 16.7 + (i - 4) * 3.34,
        i * 50,
        (i + 1) * 50
      )
    )
    expect(keyframeAlignedEvictEnd(longGop, 13, 10)).toBe(0)
    expect(keyframeAlignedEvictEnd(longGop, 13, 2)).toBe(0)
    expect(keyframeAlignedEvictEnd(longGop, 28, 10)).toBeCloseTo(16.699, 3)
    const dts = new Float64Array(350)
    for (const seg of longGop) {
      const spanMs = (seg.endSec - seg.startSec) * 1000
      for (let i = seg.videoStart; i < seg.videoEnd; i += 1) {
        dts[i] = Math.round(seg.startSec * 1000 + ((i - seg.videoStart) / 50) * spanMs)
      }
    }
    const ctts = new Int32Array(350)
    ctts[250] = -100
    expect(
      keyframeAlignedEvictEnd(longGop, 28, 10, {
        timescale: 1000,
        sampleDts: dts,
        sampleCtts: ctts,
        sampleDurations: new Uint32Array(350).fill(67)
      })
    ).toBeCloseTo(16.599, 3)
  })

  it('handles proactive hysteresis and quota-exceeded reactive eviction across multiple buffered ranges', async () => {
    const segments = Array.from({ length: 40 }, (_, i) =>
      makeSeg(i, i, i, i + 1, i * 10, (i + 1) * 10)
    )
    const cursor = createSegmentScanCursor()
    const ranges: [number, number][] = [
      [0, 12],
      [25, 38]
    ]
    const removed: [number, number][] = []
    let throwQuotaOnce = false
    const sb = {
      updating: false,
      buffered: {
        get length() {
          return ranges.length
        },
        start: (i: number) => ranges[i]![0],
        end: (i: number) => ranges[i]![1]
      },
      appendBuffer: () => {
        if (throwQuotaOnce) {
          throwQuotaOnce = false
          throw new DOMException('Quota exceeded', 'QuotaExceededError')
        }
      },
      remove: (start: number, end: number) => {
        removed.push([start, end])
        if (start === 0 && ranges[0] && end > ranges[0][0]) {
          ranges[0][0] = Math.ceil(end)
        } else {
          const lastRange = ranges.at(-1)
          if (lastRange && end >= lastRange[1]) {
            lastRange[1] = start
          }
        }
      },
      addEventListener: () => {},
      removeEventListener: () => {}
    }
    const media = { currentTime: 11 }
    const signal = new AbortController().signal
    const bytes = new Uint8Array(8)

    // At t=11, behindTarget <= 1 < EVICT_HYSTERESIS_SEC(2), so proactive eviction does nothing.
    expect(
      await appendWithQuotaEviction({
        sb,
        segments,
        bytes,
        media,
        signal,
        isClosed: () => false,
        allowProactiveEvict: true,
        cursor
      })
    ).toBe(false)
    expect(removed).toEqual([])

    // At t=13, behindTarget is 2.999 (> 2 hysteresis over buffered.start(0) = 0), so proactive eviction fires.
    media.currentTime = 13
    expect(
      await appendWithQuotaEviction({
        sb,
        segments,
        bytes,
        media,
        signal,
        isClosed: () => false,
        allowProactiveEvict: true,
        cursor
      })
    ).toBe(true)
    expect(removed).toEqual([[0, 2.999]])

    // QuotaExceededError triggers aggressive eviction: behind (margin 2s -> 10.999) AND future (> t+11=24 -> 24).
    throwQuotaOnce = true
    expect(
      await appendWithQuotaEviction({
        sb,
        segments,
        bytes,
        media,
        signal,
        isClosed: () => false,
        allowProactiveEvict: true,
        cursor
      })
    ).toBe(true)
    expect(removed).toEqual([
      [0, 2.999],
      [0, 10.999],
      [24, 38]
    ])
  })
})
