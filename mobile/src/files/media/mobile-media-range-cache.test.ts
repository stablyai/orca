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

describe('mobile-media-source-buffer invariants', () => {
  it('realigns nextSegIndex to the buffered end when seeking backward into an already-buffered range', () => {
    const segments: Mp4Segment[] = [0, 1, 2, 3, 4].map((index) => ({
      index,
      keyframeSegmentIndex: index,
      startsWithKeyframe: true,
      startSec: index * 2,
      endSec: (index + 1) * 2,
      videoStart: index * 60,
      videoEnd: (index + 1) * 60,
      audioStart: 0,
      audioEnd: 0
    }))
    const buffered = {
      length: 2,
      start: (i: number) => (i === 0 ? 0 : 8),
      end: (i: number) => (i === 0 ? 4 : 10)
    }
    const sb = { buffered }
    // Seeking to t=1s inside [0..4s] must schedule segment 2 (4..6s), not stay at tail (segment 5).
    expect(resolveSeekSegmentIndex(segments, sb, 1, 4)).toBe(2)
    // Seeking to unbuffered t=5s schedules segment 2 (4..6s).
    expect(resolveSeekSegmentIndex(segments, sb, 5, 4)).toBe(2)
    // Seeking to 200ms before mid-timeline buffered [8..10s] must NOT treat t=7.8s as buffered.
    expect(resolveSeekSegmentIndex(segments, sb, 7.8, 4)).toBe(3)
    // Mid-GOP non-keyframe continuation is allowed only when the prior append was contiguous (seg 1 -> seg 2).
    const midGop: Mp4Segment[] = segments.map((s) =>
      s.index === 1 || s.index === 2
        ? { ...s, startsWithKeyframe: false, keyframeSegmentIndex: 0 }
        : s
    )
    expect(resolveSeekSegmentIndex(midGop, sb, 1, 1)).toBe(2)
    expect(resolveSeekSegmentIndex(midGop, sb, 1, 4)).toBe(0)
    // Negative ctts (-0.1s) shifts seg 1 [2..4s] to PTS [1.9..3.9s]; seeking inside [0..3.9s] must advance to seg 2.
    const negDts = new Float64Array(300)
    const negCtts = new Int32Array(300).fill(-100)
    const negDurs = new Uint32Array(300).fill(33)
    for (let i = 0; i < 300; i += 1) {
      negDts[i] = Math.floor((i * 2000) / 60)
    }
    const shiftedSb = { buffered: { length: 1, start: () => 0, end: () => 3.9 } }
    expect(
      resolveSeekSegmentIndex(segments, shiftedSb, 1, 1, {
        timescale: 1000,
        sampleDts: negDts,
        sampleCtts: negCtts,
        sampleDurations: negDurs
      })
    ).toBe(2)
    // B-frame reorder gap across seg 1 -> seg 2: seg 1 ends at PTS 0.52s while [0.36..0.48s] lives in seg 2.
    const reorderedPts = [
      0, 120, 40, 80, 240, 160, 200, 360, 280, 320, 480, 400, 440, 600, 520, 560
    ]
    const reorderedDts = Float64Array.from(reorderedPts, (_, i) => i * 40)
    const reorderedCtts = Int32Array.from(reorderedPts, (pts, i) => pts - i * 40)
    const reorderedSegs: Mp4Segment[] = [
      [0, 6],
      [6, 11],
      [11, 16]
    ].map(([videoStart, videoEnd], index) => ({
      index,
      keyframeSegmentIndex: 0,
      startsWithKeyframe: index === 0,
      startSec: videoStart! * 0.04,
      endSec: videoEnd! * 0.04,
      videoStart: videoStart!,
      videoEnd: videoEnd!,
      audioStart: 0,
      audioEnd: 0
    }))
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
        sampleDts: reorderedDts,
        sampleCtts: reorderedCtts,
        sampleDurations: new Uint32Array(16).fill(40)
      })
    ).toBe(2)
  })

  it('rejects waitSourceBufferUpdate immediately when AbortSignal is already aborted', async () => {
    const ac = new AbortController()
    ac.abort()
    const noop = () => {}
    const sb = { updating: true, addEventListener: noop, removeEventListener: noop }
    await expect(waitSourceBufferUpdate(sb, ac.signal)).rejects.toThrow('Media stream aborted.')
  })

  it('never evicts the playhead GOP when keyframes are far apart', () => {
    // 16.7s GOP split across 3s segments: keyframes only at segments 0 (0s) and 5 (16.7s).
    const longGop: Mp4Segment[] = [0, 1, 2, 3, 4, 5, 6].map((index) => ({
      index,
      keyframeSegmentIndex: index < 5 ? 0 : 5,
      startsWithKeyframe: index === 0 || index === 5,
      startSec: index < 5 ? index * 3.34 : 16.7 + (index - 5) * 3.34,
      endSec: index < 5 ? (index + 1) * 3.34 : 16.7 + (index - 4) * 3.34,
      videoStart: index * 50,
      videoEnd: (index + 1) * 50,
      audioStart: 0,
      audioEnd: 0
    }))
    // At t=13s, playhead is still inside GOP 0 [0..16.7s]: neither normal (10s) nor aggressive (2s) may evict.
    expect(keyframeAlignedEvictEnd(longGop, 13, 10)).toBe(0)
    expect(keyframeAlignedEvictEnd(longGop, 13, 2)).toBe(0)
    // At t=28s (inside GOP 1 [16.7..]), evict cleanly stops right before the 16.7s keyframe.
    expect(keyframeAlignedEvictEnd(longGop, 28, 10)).toBeCloseTo(16.699, 3)
    // Negative ctts (-0.1s) shifts the 16.7s keyframe's presentation time to 16.6s; cutoff must stay below 16.6s.
    const dts = new Float64Array(350)
    for (const seg of longGop) {
      const spanMs = (seg.endSec - seg.startSec) * 1000
      for (let i = seg.videoStart; i < seg.videoEnd; i += 1) {
        dts[i] = Math.round(seg.startSec * 1000 + ((i - seg.videoStart) / 50) * spanMs)
      }
    }
    const ctts = new Int32Array(350)
    ctts[250] = -100
    const durs = new Uint32Array(350).fill(67)
    expect(
      keyframeAlignedEvictEnd(longGop, 28, 10, {
        timescale: 1000,
        sampleDts: dts,
        sampleCtts: ctts,
        sampleDurations: durs
      })
    ).toBeCloseTo(16.599, 3)
  })
})
