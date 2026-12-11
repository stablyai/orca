import { MAX_FILE_RANGE_READ_BYTES } from '../../../../src/shared/file-content/file-range-read'
import { translate } from '../../i18n/mobile-i18n'
import { createMobileMp4Parser, invalidMobileMp4 } from './mobile-mp4-parser'
import * as videoBuffer from './mobile-video-buffer'
import type { MobileVideoSource } from './mobile-video-source'

const BUFFER_AHEAD_SECONDS = 4
const BUFFER_BEHIND_SECONDS = 8
const MAX_INDEX_BYTES = 8 * 1024 * 1024
const PLAYBACK_READ_CONCURRENCY = 4
const MAX_BYTES_WITHOUT_PLAYABLE_DATA = 16 * 1024 * 1024

export function canStreamMobileVideo(mimeType: string): boolean {
  return mimeType === 'video/mp4' && Boolean(videoBuffer.mediaSourceConstructor())
}

export async function streamMobileVideo(
  video: HTMLVideoElement,
  open: (signal: AbortSignal) => Promise<MobileVideoSource>,
  signal: AbortSignal,
  onFailure: (error: unknown) => void,
  startTime = 0
): Promise<void> {
  const [source, mp4] = await Promise.all([open(signal), createMobileMp4Parser()])
  const { parser, append: appendMp4, seek, prepareTracks, trimBefore } = mp4
  signal.throwIfAborted()
  const MediaSourceClass = videoBuffer.mediaSourceConstructor()!
  let indexBytes = 0
  let offset = 0
  const read = (start: number, rangeSignal: AbortSignal) =>
    source.read(start, Math.min(MAX_FILE_RANGE_READ_BYTES, source.size - start), rangeSignal)
  const appendRange = (bytes: Uint8Array) => {
    const start = offset
    offset = appendMp4(bytes, start)
    if (!Number.isSafeInteger(offset) || offset < 0 || offset === start) {
      throw invalidMobileMp4()
    }
  }
  while (!parser.moov && offset < source.size && indexBytes < MAX_INDEX_BYTES) {
    const bytes = await read(offset, signal)
    signal.throwIfAborted()
    appendRange(bytes)
    indexBytes += bytes.length
  }
  if (!parser.moov) {
    throw invalidMobileMp4()
  }
  const info = parser.getInfo()
  const tracks = [...info.videoTracks, ...info.audioTracks]
  const duration = info.duration / info.timescale
  const codecs = `video/mp4; codecs="${tracks.map((track) => track.codec).join(',')}"`
  if (
    info.isFragmented ||
    info.videoTracks.length !== 1 ||
    info.audioTracks.length > 1 ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    !MediaSourceClass.isTypeSupported(codecs)
  ) {
    throw new Error(
      translate(
        'files.fileMediaPreview.unsupportedMp4',
        'This MP4 cannot be streamed on this device.'
      )
    )
  }
  const sizePerSegment = prepareTracks(tracks, source.size, MAX_BYTES_WITHOUT_PLAYABLE_DATA)

  const sourceMedia = new MediaSourceClass()
  const uri = URL.createObjectURL(sourceMedia)
  const opened = videoBuffer.waitForMediaEvent(sourceMedia, 'sourceopen', signal, video)
  video.disableRemotePlayback = true
  video.src = uri
  signal.addEventListener(
    'abort',
    () => {
      video.pause()
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(uri)
    },
    { once: true }
  )
  await opened
  const buffer = sourceMedia.addSourceBuffer(codecs)
  sourceMedia.duration = duration
  const segmentOptions = { nbSamples: 16, rapAlignement: false, sizePerSegment }
  tracks.forEach(({ id }) => parser.setSegmentOptions(id, null, segmentOptions))
  const segments: ArrayBuffer[] = []
  parser.onSegment = (id, _user, bytes, sample) => {
    segments.push(bytes)
    mp4.releaseSegment(id, sample)
  }
  const append = (bytes: ArrayBuffer) => update(() => buffer.appendBuffer(bytes))
  const update = async (operation: () => void) => {
    signal.throwIfAborted()
    operation()
    await videoBuffer.waitForMediaEvent(buffer, 'updateend', signal)
  }
  await append(parser.initializeSegmentation().buffer)

  let seekTo: number | undefined = Math.max(0, Math.min(startTime, duration - 0.001))
  if (seekTo > 0) {
    video.currentTime = seekTo
  }
  let prerollStart: number | undefined
  let firstMediaTime = 0
  let cursorEnd: number | undefined
  let evicted: { start: number; end: number }[] = []
  let trimmingFrom = Number.POSITIVE_INFINITY
  let inFlight: AbortController | undefined
  let pumping = false
  let playableEnd = 0
  let unplayableBytes = 0
  let recoveryPlayhead = -1
  signal.addEventListener('abort', () => inFlight?.abort(), { once: true })
  const playhead = () => Math.max(video.currentTime, firstMediaTime)
  const rangeEnd = (time: number, tolerance = 0) =>
    videoBuffer.findBufferedEnd(buffer.buffered, time, tolerance)
  const trimLimit = (time: number) => trimBefore(Math.min(time, prerollStart ?? time))
  const trimBehind = (cut: number) => update(() => buffer.remove(0, cut))
  const progressEnd = () =>
    videoBuffer.findPlaybackProgress(
      buffer.buffered,
      playhead(),
      prerollStart,
      cursorEnd,
      BUFFER_AHEAD_SECONDS
    )
  const pump = async () => {
    if (pumping || signal.aborted) {
      return
    }
    pumping = true
    try {
      while (!signal.aborted) {
        const time = playhead()
        const end = rangeEnd(time) ?? time
        if (seekTo === undefined && end - time >= BUFFER_AHEAD_SECONDS) {
          break
        }
        // A retained range can extend past the new parse cursor.
        const latestEnd = Math.min(progressEnd() ?? 0, mp4.emittedEnd())
        if (latestEnd > playableEnd) {
          playableEnd = latestEnd
          unplayableBytes = 0
        }
        evicted = evicted.filter((range) => range.end > end)
        const recovering = evicted.some((range) => range.start < time + BUFFER_AHEAD_SECONDS)
        if (seekTo !== undefined || recovering) {
          const target = seekTo ?? Math.max(time, end - 0.1)
          const seeking = seekTo !== undefined
          seekTo = undefined
          evicted = []
          segments.length = 0
          // A decoder must restart from a keyframe, which may precede the requested time.
          const restart = seek(Math.max(0, Math.min(target, duration - 0.001)))
          offset = restart.offset
          prerollStart = restart.prerollStart
          cursorEnd = undefined
          if (target === 0) {
            firstMediaTime = prerollStart
          }
          // Replaying over an old GOP can shrink its buffered end and hide refill progress.
          const cut =
            rangeEnd(prerollStart, 0.05) === undefined
              ? target + BUFFER_AHEAD_SECONDS * 2
              : prerollStart
          const last = buffer.buffered.length - 1
          const bufferedEnd = last >= 0 ? buffer.buffered.end(last) : 0
          if (seeking && bufferedEnd > cut) {
            trimmingFrom = cut
            try {
              await update(() => buffer.remove(cut, bufferedEnd))
            } finally {
              trimmingFrom = Number.POSITIVE_INFINITY
            }
            if (seekTo !== undefined) {
              continue
            }
          }
          // Allow refilling once at the playhead. Repeated evictions keep the progress watermark.
          if (seeking || time > recoveryPlayhead) {
            playableEnd = prerollStart
            unplayableBytes = 0
            recoveryPlayhead = seeking ? -1 : time
          }
          parser.start()
        }
        if (!video.seeking && rangeEnd(playhead()) !== undefined) {
          prerollStart = undefined
        }
        const cutoff = trimLimit(time - BUFFER_BEHIND_SECONDS)
        if (buffer.buffered.length && buffer.buffered.start(0) < cutoff - BUFFER_AHEAD_SECONDS) {
          await trimBehind(cutoff)
        }
        if (segments.length) {
          for (const segment of segments.splice(0)) {
            if (seekTo !== undefined) {
              break
            }
            await videoBuffer.appendVideoSegment(
              buffer,
              () => append(segment),
              trimBehind,
              () => trimLimit(playhead()),
              () => seekTo === undefined
            )
          }
          if (seekTo === undefined) {
            cursorEnd = progressEnd() ?? cursorEnd
          }
          continue
        }
        if (seekTo !== undefined) {
          continue
        }
        if (offset >= source.size) {
          if (sourceMedia.readyState === 'open') {
            sourceMedia.endOfStream()
          }
          return
        }
        if (unplayableBytes >= MAX_BYTES_WITHOUT_PLAYABLE_DATA) {
          throw videoBuffer.noPlayableBufferError()
        }
        inFlight = new AbortController()
        const reads = []
        try {
          let position = offset
          for (
            let readAt = position;
            readAt < source.size && reads.length < PLAYBACK_READ_CONCURRENCY;
            readAt += MAX_FILE_RANGE_READ_BYTES
          ) {
            reads.push(
              read(readAt, inFlight.signal).then(
                (value) => ({ value }),
                (error: unknown) => ({ error })
              )
            )
          }
          for (const pending of reads) {
            if (offset !== position) {
              break
            }
            const chunk = await pending
            inFlight.signal.throwIfAborted()
            if ('error' in chunk) {
              throw chunk.error
            }
            appendRange(chunk.value)
            unplayableBytes += chunk.value.length
            position += chunk.value.length
          }
        } catch (error) {
          if (!inFlight.signal.aborted) {
            throw error
          }
        } finally {
          inFlight.abort()
          // Release canceled reads before opening another batch.
          await Promise.all(reads)
          inFlight = undefined
        }
      }
    } catch (error) {
      if (!signal.aborted) {
        onFailure(error)
      }
    } finally {
      pumping = false
    }
  }
  video.addEventListener(
    'seeking',
    () => {
      // Continue the same range, including short seeks just past the data already appended.
      if (
        seekTo !== undefined ||
        playhead() > mp4.emittedEnd() + BUFFER_AHEAD_SECONDS ||
        !videoBuffer.canContinueBufferedSeek(
          buffer.buffered,
          cursorEnd,
          playhead(),
          BUFFER_AHEAD_SECONDS
        )
      ) {
        seekTo = video.currentTime
        inFlight?.abort()
        segments.length = 0
      }
      void pump()
    },
    { signal }
  )
  buffer.addEventListener(
    'bufferedchange',
    (event) => {
      // ManagedSourceBuffer can evict ahead of playback without seeking.
      evicted.push(...videoBuffer.removedVideoRanges(event, playhead(), trimmingFrom))
      if (evicted.length) {
        void pump()
      }
    },
    { signal }
  )
  for (const event of ['timeupdate', 'waiting', 'play']) {
    video.addEventListener(event, () => void pump(), { signal })
  }
  await pump()
}
