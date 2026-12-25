// Monotonic segment scan cursor and keyframe-aligned PTS cutoff helpers for progressive MP4 playback.

import type { Mp4Segment, Mp4Track } from '../../../../src/shared/file-preview/mp4/mp4-movie-parser'

export type KeyframePtsTrack = Pick<
  Mp4Track,
  'timescale' | 'sampleDts' | 'sampleCtts' | 'sampleDurations'
>

/** Monotonic scan cursor + lazy PTS-bounds cache keeping forward playback eviction/seek O(N) total. */
export type SegmentScanCursor = {
  segments: readonly Mp4Segment[] | null
  segmentCount: number
  video: KeyframePtsTrack | null
  boundsStart: Float64Array | null
  boundsEnd: Float64Array | null
  playheadTime: number
  playheadIndex: number
  evictCap: number
  evictKeyframeIndex: number
  evictBestPts: number
  bufferedEndThreshold: number
  bufferedEndIndex: number
}

export function createSegmentScanCursor(): SegmentScanCursor {
  return {
    segments: null,
    segmentCount: 0,
    video: null,
    boundsStart: null,
    boundsEnd: null,
    playheadTime: Infinity,
    playheadIndex: 0,
    evictCap: Infinity,
    evictKeyframeIndex: 0,
    evictBestPts: 0,
    bufferedEndThreshold: Infinity,
    bufferedEndIndex: 0
  }
}

export function syncSegmentScanCursor(
  cursor: SegmentScanCursor | undefined,
  segments: readonly Mp4Segment[],
  video?: KeyframePtsTrack | null
): SegmentScanCursor | undefined {
  if (!cursor) {
    return undefined
  }
  const normalizedVideo = video ?? null
  if (
    cursor.segments !== segments ||
    cursor.segmentCount !== segments.length ||
    cursor.video !== normalizedVideo
  ) {
    Object.assign(cursor, createSegmentScanCursor())
    cursor.segments = segments
    cursor.segmentCount = segments.length
    cursor.video = normalizedVideo
  }
  return cursor
}

function segmentPtsSec(seg: Mp4Segment, video?: KeyframePtsTrack | null): number {
  if (!video || seg.videoEnd <= seg.videoStart) {
    return seg.startSec
  }
  return (
    (video.sampleDts[seg.videoStart]! + (video.sampleCtts?.[seg.videoStart] ?? 0)) / video.timescale
  )
}

function segmentPtsBounds(
  seg: Mp4Segment,
  video?: KeyframePtsTrack | null
): { start: number; end: number } {
  if (!video || seg.videoEnd <= seg.videoStart) {
    return { start: seg.startSec, end: seg.endSec }
  }
  let minTick = Infinity
  let maxEndTick = -Infinity
  for (let i = seg.videoStart; i < seg.videoEnd; i += 1) {
    const pts = video.sampleDts[i]! + (video.sampleCtts?.[i] ?? 0)
    const end = pts + video.sampleDurations[i]!
    if (pts < minTick) {
      minTick = pts
    }
    if (end > maxEndTick) {
      maxEndTick = end
    }
  }
  return { start: minTick / video.timescale, end: maxEndTick / video.timescale }
}

export function getSegmentPtsBounds(
  segments: readonly Mp4Segment[],
  index: number,
  video?: KeyframePtsTrack | null,
  cursor?: SegmentScanCursor
): { start: number; end: number } {
  const seg = segments[index]!
  if (!video || seg.videoEnd <= seg.videoStart) {
    return { start: seg.startSec, end: seg.endSec }
  }
  if (!cursor) {
    return segmentPtsBounds(seg, video)
  }
  let starts = cursor.boundsStart
  let ends = cursor.boundsEnd
  if (!starts || !ends) {
    starts = new Float64Array(segments.length)
    ends = new Float64Array(segments.length)
    starts.fill(Number.NaN)
    ends.fill(Number.NaN)
    cursor.boundsStart = starts
    cursor.boundsEnd = ends
  }
  const cachedEnd = ends[index]!
  if (!Number.isNaN(cachedEnd)) {
    return { start: starts[index]!, end: cachedEnd }
  }
  const computed = segmentPtsBounds(seg, video)
  starts[index] = computed.start
  ends[index] = computed.end
  return computed
}

export function findPlayheadSegmentIndex(
  segments: readonly Mp4Segment[],
  currentTime: number,
  video?: KeyframePtsTrack | null,
  cursor?: SegmentScanCursor
): number {
  const count = segments.length
  if (count === 0) {
    return -1
  }
  const start = cursor && currentTime >= cursor.playheadTime ? cursor.playheadIndex : 0
  let idx = count - 1
  for (let i = start; i < count; i += 1) {
    if (i === count - 1 || currentTime < getSegmentPtsBounds(segments, i, video, cursor).end) {
      idx = i
      break
    }
  }
  if (cursor && !Number.isNaN(currentTime)) {
    cursor.playheadTime = currentTime
    cursor.playheadIndex = idx
  }
  return idx
}

export function findFirstSegmentEndingAfter(
  segments: readonly Mp4Segment[],
  threshold: number,
  video?: KeyframePtsTrack | null,
  cursor?: SegmentScanCursor
): number {
  const count = segments.length
  const start = cursor && threshold >= cursor.bufferedEndThreshold ? cursor.bufferedEndIndex : 0
  let idx = count
  for (let i = start; i < count; i += 1) {
    if (getSegmentPtsBounds(segments, i, video, cursor).end > threshold) {
      idx = i
      break
    }
  }
  if (cursor && !Number.isNaN(threshold)) {
    cursor.bufferedEndThreshold = threshold
    cursor.bufferedEndIndex = idx
  }
  return idx < count ? idx : -1
}

/** Returns a presentation-time keyframe-aligned behind-eviction cutoff protecting the active GOP. */
export function keyframeAlignedEvictEnd(
  segments: readonly Mp4Segment[],
  currentTime: number,
  behindMargin: number,
  video?: KeyframePtsTrack | null,
  cursor?: SegmentScanCursor
): number {
  const syncedCursor = syncSegmentScanCursor(cursor, segments, video)
  const playheadIdx = findPlayheadSegmentIndex(segments, currentTime, video, syncedCursor)
  if (playheadIdx < 0) {
    return 0
  }
  const playheadSeg = segments[playheadIdx]!
  const playheadGopPts = segmentPtsSec(segments[playheadSeg.keyframeSegmentIndex]!, video)
  const cap = Math.min(Math.max(0, currentTime - behindMargin), playheadGopPts)
  if (!(cap > 0.01)) {
    return 0
  }
  const reuseEvictCursor = syncedCursor !== undefined && cap >= syncedCursor.evictCap
  let i = reuseEvictCursor ? syncedCursor.evictKeyframeIndex : 0
  let best = reuseEvictCursor ? syncedCursor.evictBestPts : 0
  for (; i < segments.length; i += 1) {
    const seg = segments[i]!
    if (!seg.startsWithKeyframe) {
      continue
    }
    const pts = segmentPtsSec(seg, video)
    if (pts <= cap + 0.001) {
      best = pts
    } else {
      break
    }
  }
  if (syncedCursor) {
    syncedCursor.evictCap = cap
    syncedCursor.evictKeyframeIndex = i
    syncedCursor.evictBestPts = best
  }
  return best > 0.01 ? best - 0.001 : 0
}

export function keyframeAlignedFutureStart(
  segments: readonly Mp4Segment[],
  minTime: number,
  video?: KeyframePtsTrack | null
): number | null {
  for (const seg of segments) {
    if (seg.startsWithKeyframe) {
      const pts = segmentPtsSec(seg, video)
      if (pts >= minTime) {
        return pts
      }
    }
  }
  return null
}
