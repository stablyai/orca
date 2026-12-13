import { describe, expect, it } from 'vitest'
import { createCachedRangeReader } from './mobile-media-range-cache'
import {
  keyframeAlignedEvictEnd,
  resolveSeekSegmentIndex,
  waitSourceBufferUpdate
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
  it('realigns nextSegIndex to the buffered end when seeking backward into an already-buffered range', () => {
    const segments = [0, 1, 2, 3, 4].map((i) =>
      makeSeg(i, i, i * 2, (i + 1) * 2, i * 60, (i + 1) * 60)
    )
    const sb = {
      buffered: {
        length: 2,
        start: (i: number) => (i === 0 ? 0 : 8),
        end: (i: number) => (i === 0 ? 4 : 10)
      }
    }
    expect(resolveSeekSegmentIndex(segments, sb, 1, 4)).toBe(2)
    expect(resolveSeekSegmentIndex(segments, sb, 5, 4)).toBe(2)
    expect(resolveSeekSegmentIndex(segments, sb, 7.8, 4)).toBe(3)
    const midGop = segments.map((s) =>
      s.index === 1 || s.index === 2
        ? { ...s, startsWithKeyframe: false, keyframeSegmentIndex: 0 }
        : s
    )
    expect(resolveSeekSegmentIndex(midGop, sb, 1, 1)).toBe(2)
    expect(resolveSeekSegmentIndex(midGop, sb, 1, 4)).toBe(0)
    const negTrack = {
      timescale: 1000,
      sampleDts: Float64Array.from({ length: 300 }, (_, i) => Math.floor((i * 2000) / 60)),
      sampleCtts: new Int32Array(300).fill(-100),
      sampleDurations: new Uint32Array(300).fill(33)
    }
    const shiftedSb = { buffered: { length: 1, start: () => 0, end: () => 3.9 } }
    expect(resolveSeekSegmentIndex(segments, shiftedSb, 1, 1, negTrack)).toBe(2)
    // B-frame reorder gap across seg 1 -> seg 2: seg 1 ends at PTS 0.52s while [0.36..0.48s] lives in seg 2.
    const pts = [0, 120, 40, 80, 240, 160, 200, 360, 280, 320, 480, 400, 440, 600, 520, 560]
    const reorderedSegs = [
      makeSeg(0, 0, 0, 0.24, 0, 6),
      makeSeg(1, 0, 0.24, 0.44, 6, 11),
      makeSeg(2, 0, 0.44, 0.64, 11, 16)
    ]
    const gappedSb = {
      buffered: {
        length: 2,
        start: (i: number) => (i === 0 ? 0 : 0.48),
        end: (i: number) => (i === 0 ? 0.36 : 0.52)
      }
    }
    expect(
      resolveSeekSegmentIndex(reorderedSegs, gappedSb, 0.05, 1, {
        timescale: 1000,
        sampleDts: Float64Array.from(pts, (_, i) => i * 40),
        sampleCtts: Int32Array.from(pts, (p, i) => p - i * 40),
        sampleDurations: new Uint32Array(16).fill(40)
      })
    ).toBe(2)
  })

  it('rejects waitSourceBufferUpdate immediately when AbortSignal is already aborted', async () => {
    const ac = new AbortController()
    ac.abort()
    const noop = () => {}
    await expect(
      waitSourceBufferUpdate(
        { updating: true, addEventListener: noop, removeEventListener: noop },
        ac.signal
      )
    ).rejects.toThrow('Media stream aborted.')
  })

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
})
