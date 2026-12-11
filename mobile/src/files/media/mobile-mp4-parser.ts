import type { Box, MultiBufferStream } from 'mp4box'
import { translate } from '../../i18n/mobile-i18n'

// A short index can describe many samples. Bound the parser's per-file object allocation.
const MAX_INDEX_SAMPLES = 500_000
const MAX_INDEX_GROUP_WORK = MAX_INDEX_SAMPLES
const SAMPLE_TABLE_HEADER_BYTES = 12

export function invalidMobileMp4(cause?: unknown): Error {
  return new Error(
    translate('files.fileMediaPreview.invalidMp4', 'Unable to read this MP4 video.'),
    { cause }
  )
}

export async function createMobileMp4Parser() {
  const { BoxParser, createFile, MP4BoxBuffer } = await import('mp4box')
  const { box } = BoxParser
  const original = { stsz: box.stsz, stz2: box.stz2, moov: box.moov, moof: box.moof }
  const parser = createFile(true)
  parser.onError = (_module, message) => {
    throw invalidMobileMp4(message)
  }
  let remaining = MAX_INDEX_SAMPLES
  let playbackFileSize: number | undefined
  const timeline = new Map<number, { mediaStart: number; presentationEnd: number }>()
  let videoId: number | undefined
  let keyframeTimes: number[] = []
  const emittedEnds = new Map<number, number>()
  const toMovieTime = (id: number, mediaTime: number) =>
    Math.max(0, mediaTime - (timeline.get(id)?.mediaStart ?? 0))

  const validateTable = (
    stream: MultiBufferStream,
    sampleBox: Box,
    bitsPerSample: (field: number) => number
  ) => {
    const position = stream.getPosition()
    const boxBytes = sampleBox.size - (sampleBox.hdr_size ?? sampleBox.size)
    if (boxBytes < SAMPLE_TABLE_HEADER_BYTES || stream.readUint32() !== 0) {
      throw invalidMobileMp4()
    }
    const bits = bitsPerSample(stream.readUint32())
    const count = stream.readUint32()
    if (count > remaining || Math.ceil((count * bits) / 8) > boxBytes - SAMPLE_TABLE_HEADER_BYTES) {
      throw invalidMobileMp4()
    }
    remaining -= count
    stream.seek(position)
  }
  const bounded = {
    stsz: class extends original.stsz {
      override parse(stream: MultiBufferStream) {
        validateTable(stream, this, (size) => (size === 0 ? 32 : 0))
        super.parse(stream)
      }
    },
    stz2: class extends original.stz2 {
      override parse(stream: MultiBufferStream) {
        validateTable(stream, this, (field) => {
          if (field !== 4 && field !== 8 && field !== 16) {
            throw invalidMobileMp4()
          }
          return field
        })
        super.parse(stream)
      }
    },
    moov: class extends original.moov {
      override parse(stream: MultiBufferStream) {
        super.parse(stream)
        let groupWork = 0
        for (const { mdia } of this.traks) {
          const { stsz, stz2, sbgps, sgpds } = mdia.minf.stbl
          const samples = (stsz ?? stz2)?.sample_sizes.length ?? 0
          const groupKeys = sbgps.length + sgpds.filter((group) => group.version >= 2).length
          // Bound both group matching and per-sample expansion before MP4Box builds the lists.
          groupWork += sbgps.length * sgpds.length + samples * groupKeys
          if (groupWork > MAX_INDEX_GROUP_WORK) {
            throw invalidMobileMp4()
          }
        }
      }
    },
    // Progressive preview already falls back for fragmented input.
    moof: class extends original.moof {
      override parse(): never {
        throw invalidMobileMp4()
      }
    }
  }

  return {
    parser,
    prepareTracks(tracks: readonly { id: number }[], fileSize: number, maxSampleBytes: number) {
      const movieTimescale = parser.moov.mvhd.timescale
      // Leave room for each selected track to emit a segment within the stall budget.
      const trackByteBudget = maxSampleBytes / tracks.length
      const trackEnds: number[] = []
      let tailTolerance = 1 / movieTimescale
      let largestSample = 0
      for (const { id } of tracks) {
        const track = parser.getTrackById(id)
        let presentationEnd = 0
        for (const { offset, size, cts, duration, timescale, description_index } of track.samples) {
          if (
            !Number.isSafeInteger(offset) ||
            !Number.isSafeInteger(size) ||
            offset < 0 ||
            size < 0 ||
            size > trackByteBudget ||
            offset > fileSize - size ||
            description_index !== 0
          ) {
            throw invalidMobileMp4()
          }
          largestSample = Math.max(largestSample, size)
          presentationEnd = Math.max(presentationEnd, (cts + duration) / timescale)
        }
        const lastSample = track.samples.at(-1)
        if (!lastSample || !Number.isFinite(presentationEnd) || presentationEnd <= 0) {
          throw invalidMobileMp4()
        }
        trackEnds.push(track.tkhd.duration / movieTimescale)
        const frameDuration = lastSample.duration / lastSample.timescale
        tailTolerance = Math.max(tailTolerance, frameDuration)
        const edits = track.edts?.elst?.entries
        const edit = edits?.[0]
        const mediaStart = edit ? edit.media_time / track.mdia.mdhd.timescale : 0
        if (edit) {
          const editedDuration = edit.segment_duration / movieTimescale
          // Keep head trims and normal frame rounding. MSE cannot preserve delayed or clipped tails.
          if (
            edits.length !== 1 ||
            !Number.isFinite(mediaStart) ||
            mediaStart < 0 ||
            edit.media_rate_integer !== 1 ||
            edit.media_rate_fraction !== 0 ||
            !Number.isFinite(editedDuration) ||
            editedDuration <= 0 ||
            Math.abs(presentationEnd - mediaStart - editedDuration) >
              frameDuration + 1 / movieTimescale
          ) {
            throw invalidMobileMp4()
          }
        }
        timeline.set(id, { mediaStart, presentationEnd })
      }
      // A multiplexed SourceBuffer needs both tracks until EOF, aside from frame rounding.
      if (Math.max(...trackEnds) - Math.min(...trackEnds) > tailTolerance + 1 / movieTimescale) {
        throw invalidMobileMp4()
      }
      const trackId = tracks[0].id
      videoId = trackId
      keyframeTimes = parser
        .getTrackById(trackId)
        .samples.filter((sample) => sample.is_sync)
        .map((sample) => toMovieTime(trackId, sample.cts / sample.timescale))
        .sort((a, b) => a - b)
      playbackFileSize = fileSize
      // MP4Box checks the target after adding a sample. Reserve room for that sample.
      return Math.max(1, Math.min(maxSampleBytes / 4, trackByteBudget - largestSample))
    },
    trimBefore(time: number): number {
      let first = 0
      let last = keyframeTimes.length
      while (first < last) {
        const mid = Math.floor((first + last) / 2)
        if (keyframeTimes[mid] <= time) {
          first = mid + 1
        } else {
          last = mid
        }
      }
      // MSE can extend a removal to the next keyframe. Keep the current GOP intact.
      return first > 0 ? Math.max(0, keyframeTimes[first - 1] - 0.001) : 0
    },
    append(bytes: Uint8Array, start: number): number {
      const input = MP4BoxBuffer.fromArrayBuffer(new Uint8Array(bytes).buffer, start)
      if (playbackFileSize !== undefined) {
        // MP4Box copies partial samples as it reads them. Unselected bytes need no raw cache.
        parser.stream.buffers.length = 0
        parser.stream.insertBuffer(input)
        parser.nextSeekPosition = 0
        parser.processSamples()
        return parser.nextSeekPosition || playbackFileSize
      }
      // The library's registry is shared. Override it only for this synchronous append.
      Object.assign(box, bounded)
      try {
        return parser.appendBuffer(input)
      } finally {
        Object.assign(box, original)
      }
    },
    releaseSegment(id: number, nextSample: number) {
      const track = parser.fragmentedTracks.find((track) => track.id === id)!
      let end = emittedEnds.get(id) ?? 0
      // MP4Box calls onSegment before advancing lastSegmentSampleNumber.
      for (let i = track.state.lastSegmentSampleNumber; i < nextSample; i += 1) {
        const { cts, duration, timescale } = track.trak.samples[i]
        end = Math.max(end, toMovieTime(id, (cts + duration) / timescale))
      }
      emittedEnds.set(id, end)
      parser.releaseUsedSamples(id, nextSample)
    },
    emittedEnd() {
      return Math.min(...parser.fragmentedTracks.map(({ id }) => emittedEnds.get(id) ?? 0))
    },
    seek(time: number): { offset: number; prerollStart: number } {
      emittedEnds.clear()
      let offset = Number.POSITIVE_INFINITY
      let prerollStart = 0
      let trackTime = time
      parser.nextSeekPosition = 0
      for (const { trak, id } of parser.fragmentedTracks) {
        // A superseded seek may have allocated the sample at the old cursor.
        if (trak.nextSample < trak.samples.length) {
          parser.releaseUsedSamples(id, trak.nextSample + 1)
        }
        const edit = timeline.get(id)
        const mediaTime = trackTime + (edit?.mediaStart ?? 0)
        if (mediaTime >= (edit?.presentationEnd ?? parser.getTrackDuration(trak))) {
          trak.nextSample = trak.samples.length
          parser.resetFragmentedTrackStateAfterSeek(trak, trak.nextSample)
          continue
        }
        const target = parser.seekTrack(mediaTime, true, trak)
        offset = Math.min(offset, target.offset)
        const movieTime = toMovieTime(id, target.time)
        // Tracks share one SourceBuffer, so audio must cover video preroll as well.
        if (id === videoId) {
          trackTime = Math.min(time, movieTime)
        }
        prerollStart = Math.max(prerollStart, movieTime)
        if (trak.nextSample < trak.lastValidSample) {
          trak.lastValidSample = trak.nextSample
        }
      }
      return {
        offset: Number.isFinite(offset)
          ? parser.stream.getEndFilePositionAfter(offset)
          : (playbackFileSize ?? parser.nextParsePosition),
        prerollStart
      }
    }
  }
}
