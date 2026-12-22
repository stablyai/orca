import { describe, expect, it } from 'vitest'
import type { Mp4Segment } from '../../../../src/shared/file-preview/mp4/mp4-movie-parser'
import {
  appendWithQuotaEviction,
  createSegmentScanCursor,
  resolveSeekSegmentIndex
} from './mobile-media-source-buffer'

const SEGMENTS = 600
const SAMPLES_PER_SEG = 30
const TIMESCALE = 30_000
const SAMPLE_DUR = 1_000

function buildSixHundredSegmentFixture() {
  const totalSamples = SEGMENTS * SAMPLES_PER_SEG
  const sampleDts = new Float64Array(totalSamples)
  const sampleCtts = new Int32Array(totalSamples)
  const sampleDurations = new Uint32Array(totalSamples)
  const segments: Mp4Segment[] = []

  for (let s = 0; s < SEGMENTS; s += 1) {
    const videoStart = s * SAMPLES_PER_SEG
    const videoEnd = videoStart + SAMPLES_PER_SEG
    for (let i = videoStart; i < videoEnd; i += 1) {
      sampleDts[i] = i * SAMPLE_DUR
      sampleDurations[i] = SAMPLE_DUR
      const mod = (i - videoStart) % 3
      sampleCtts[i] = mod === 0 ? 0 : mod === 1 ? SAMPLE_DUR : -SAMPLE_DUR
    }
    segments.push({
      index: s,
      keyframeSegmentIndex: s,
      startsWithKeyframe: true,
      startSec: s,
      endSec: s + 1,
      videoStart,
      videoEnd,
      audioStart: 0,
      audioEnd: 0
    })
  }

  return {
    segments,
    video: {
      timescale: TIMESCALE,
      sampleDts,
      sampleCtts,
      sampleDurations
    }
  }
}

// #66854 (STA-27589): proactive eviction on every segment append rescanned segments from 0
// (~7.29M sampleDts reads over 600 segments). Hysteresis gating + monotonic scan cursor keeps
// uninterrupted playback linear in total samples and zero-work when no removal is due.
describe('mobile-media-source-buffer linear eviction and seek scan contract', () => {
  it('scans zero samples when proactive eviction hysteresis is not due and stays O(N) over 600 segments', async () => {
    const { segments: rawSegments, video: rawVideo } = buildSixHundredSegmentFixture()
    let segmentReads = 0
    let sampleReads = 0
    let maxSingleAppendSampleReads = 0
    let noEvictSampleReads = 0
    let removeCount = 0

    const segments = new Proxy(rawSegments, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          segmentReads += 1
        }
        return Reflect.get(target, prop, receiver)
      }
    })
    const sampleDts = new Proxy(rawVideo.sampleDts, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          sampleReads += 1
        }
        return Reflect.get(target, prop, receiver)
      }
    })
    const video = { ...rawVideo, sampleDts }

    let bufferedStart = 0
    let bufferedEnd = 1
    const sb = {
      updating: false,
      buffered: {
        get length() {
          return bufferedEnd > bufferedStart ? 1 : 0
        },
        start: () => bufferedStart,
        end: () => bufferedEnd
      },
      appendBuffer: () => {
        bufferedEnd += 1
      },
      remove: (start: number, end: number) => {
        removeCount += 1
        if (start <= bufferedStart && end > bufferedStart) {
          bufferedStart = Math.min(bufferedEnd, Math.ceil(end))
        }
      },
      addEventListener: () => {},
      removeEventListener: () => {}
    }

    const signal = new AbortController().signal
    const media = { currentTime: 0 }
    const bytes = new Uint8Array(16)
    const cursor = createSegmentScanCursor()

    for (let segIdx = 1; segIdx < SEGMENTS; segIdx += 1) {
      media.currentTime = Math.max(0, segIdx - 6)
      const before = sampleReads
      const evicted = await appendWithQuotaEviction({
        sb,
        segments,
        video,
        bytes,
        media,
        signal,
        isClosed: () => false,
        allowProactiveEvict: true,
        cursor
      })
      const delta = sampleReads - before
      if (delta > maxSingleAppendSampleReads) {
        maxSingleAppendSampleReads = delta
      }
      if (media.currentTime < 12) {
        noEvictSampleReads += delta
      }
      if (evicted) {
        expect(
          resolveSeekSegmentIndex(segments, sb, media.currentTime, segIdx, video, cursor)
        ).toBe(segIdx + 1)
      }
    }

    expect(removeCount).toBe(194)
    expect(noEvictSampleReads).toBe(0)
    expect(sampleReads).toBeLessThanOrEqual(25_000)
    expect(maxSingleAppendSampleReads).toBeLessThanOrEqual(1_000)
    expect(segmentReads).toBeLessThanOrEqual(5_000)
  })
})
