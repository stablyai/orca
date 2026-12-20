// Progressive MP4/MOV playback over ManagedMediaSource (iOS 17.1+ WKWebView) and MediaSource (Android/Chromium).

import { buildFmp4InitSegment } from '../../../../src/shared/file-preview/mp4/mp4-fmp4-muxer'
import type { ProgressiveChunkRead } from './mobile-media-range-cache'
import { fetchSegmentBytes, probeProgressiveMp4 } from './mobile-media-segment-probe'
import * as sbUtils from './mobile-media-source-buffer'

const PROGRESSIVE_MIME_TYPES = new Set(['video/mp4', 'video/quicktime', 'audio/mp4'])
const MIN_AHEAD_SEC = 6
const MAX_AHEAD_SEC = 30
// Within the SourceBuffer quota of a phone.
const AHEAD_BUFFER_BYTES = 24 * 1024 * 1024
const SEEK_DEBOUNCE_MS = 120

export type MobileProgressiveMediaStream = {
  readonly fileSize: number
  readonly mimeCodec: string
  readonly durationSec: number
  attach(
    media: HTMLMediaElement,
    callbacks: { onError: (error: unknown) => void; onFallback: () => void }
  ): () => void
  dispose(): void
}

export function isProgressiveMp4Candidate(mimeType: string): boolean {
  return PROGRESSIVE_MIME_TYPES.has(mimeType) && sbUtils.resolveMediaSourceCtor() !== null
}

/** Probes an MP4/MOV via range reads and pre-fetches segment 0 for instant first-frame paint. */
export async function prepareProgressiveMp4Stream(args: {
  fileSize: number
  chunkSize: number
  readChunk: ProgressiveChunkRead
  initialChunk0?: Uint8Array
  signal: AbortSignal
}): Promise<MobileProgressiveMediaStream | null> {
  const MediaSourceCtor = sbUtils.resolveMediaSourceCtor()
  // Tiny files already complete in 1–2 chunks; progressive remuxing only pays off on larger media.
  if (!MediaSourceCtor || args.fileSize <= args.chunkSize * 2) {
    return null
  }
  const probed = await probeProgressiveMp4({
    ...args,
    isTypeSupported: (mimeCodec) => MediaSourceCtor.isTypeSupported(mimeCodec)
  })
  if (!probed) {
    return null
  }
  const { movie, segments, reader } = probed
  let initSegment: Uint8Array<ArrayBuffer> | null = probed.initSegment
  let firstSegment: Uint8Array<ArrayBuffer> | null = probed.firstSegment
  const isVideo = movie.video !== null
  const seg0Meta = segments[0]!
  const shortFirstSeg =
    (isVideo && seg0Meta.videoEnd - seg0Meta.videoStart < 6) ||
    (movie.audio !== null && seg0Meta.audioEnd <= seg0Meta.audioStart)
  let disposed = false
  let activeCleanup: (() => void) | null = null

  return {
    fileSize: args.fileSize,
    mimeCodec: movie.mimeCodec,
    durationSec: movie.durationSec,
    attach(media, callbacks) {
      activeCleanup?.()
      const lifecycle = new AbortController()
      let fetchAbort = new AbortController()
      let seekTimer: ReturnType<typeof setTimeout> | null = null
      let cleaned = false
      let failed = false
      let hasAppendedFirst = false
      let seq = 2
      let nextSegIndex = 1
      let lastAppendedSegIndex = 0
      let pumping = false
      let evictedWhilePumping = false
      let streamingAllowed = true
      let aheadSec = Math.min(
        MAX_AHEAD_SEC,
        Math.max(MIN_AHEAD_SEC, (AHEAD_BUFFER_BYTES * movie.durationSec) / args.fileSize)
      )
      let sourceBuffer: SourceBuffer | null = null
      const scanCursor = sbUtils.createSegmentScanCursor()
      const mediaSource = new MediaSourceCtor()
      const isClosed = (): boolean => cleaned || failed || mediaSource.readyState === 'closed'
      const clearSeekTimer = (): void => {
        if (seekTimer !== null) {
          clearTimeout(seekTimer)
          seekTimer = null
        }
      }
      const isHiddenVideo = (): boolean =>
        isVideo && typeof document !== 'undefined' && document.visibilityState === 'hidden'

      // WebKit ManagedMediaSource requires disableRemotePlayback before assigning src.
      Reflect.set(media, 'disableRemotePlayback', true)
      const blobUrl = URL.createObjectURL(mediaSource)

      const needsPoster = (): boolean => shortFirstSeg && media.readyState < 2 && nextSegIndex <= 2

      const shouldPump = (): boolean =>
        !isClosed() &&
        hasAppendedFirst &&
        sourceBuffer !== null &&
        streamingAllowed &&
        !isHiddenVideo() &&
        nextSegIndex < segments.length &&
        (!media.paused || media.seeking || needsPoster()) &&
        segments[nextSegIndex]!.startSec <= Math.max(0, media.currentTime) + aheadSec + 2 &&
        sbUtils.bufferedAheadOf(sourceBuffer, media.currentTime) < aheadSec

      const appendBytes = (
        sb: SourceBuffer,
        bytes: Uint8Array<ArrayBuffer>,
        fetchSignal?: AbortSignal,
        allowProactiveEvict?: boolean
      ) =>
        sbUtils.appendWithQuotaEviction({
          sb,
          segments,
          video: movie.video,
          bytes,
          media,
          signal: lifecycle.signal,
          fetchSignal,
          isClosed,
          allowProactiveEvict,
          onQuotaExceeded: () => (aheadSec = MIN_AHEAD_SEC),
          cursor: scanCursor
        })
      const readSeg = (idx: number, segSeq: number, sig: AbortSignal, prefetch?: boolean) =>
        fetchSegmentBytes(movie, segments[idx]!, segSeq, reader.readRange, sig, prefetch)

      const pump = (): void => {
        if (pumping || !shouldPump()) {
          return
        }
        pumping = true
        const myAbort = fetchAbort
        void (async () => {
          try {
            while (!isClosed() && !myAbort.signal.aborted && shouldPump()) {
              const segIdx = nextSegIndex
              const bytes = await readSeg(segIdx, seq++, myAbort.signal, true)
              if (isClosed() || myAbort.signal.aborted || !sourceBuffer) {
                return
              }
              const evicted = await appendBytes(sourceBuffer, bytes, myAbort.signal, true)
              lastAppendedSegIndex = myAbort.signal.aborted ? -1 : segIdx
              if (evicted || myAbort.signal.aborted) {
                evictedWhilePumping = true
              }
              if (isClosed() || myAbort.signal.aborted) {
                return
              }
              nextSegIndex = segIdx + 1
              if (nextSegIndex >= segments.length) {
                sbUtils.endMediaSourceIfOpen(mediaSource, sourceBuffer)
              }
            }
          } catch (error: unknown) {
            if (!cleaned && !failed && !myAbort.signal.aborted) {
              failed = true
              callbacks.onError(error)
            }
          } finally {
            pumping = false
            if (evictedWhilePumping && !isClosed() && seekTimer === null) {
              evictedWhilePumping = false
              applySeek()
            } else if (!isClosed() && shouldPump()) {
              pump()
            }
          }
        })()
      }

      const applySeek = (): void => {
        if (isClosed() || !hasAppendedFirst || !sourceBuffer) {
          return
        }
        const sb = sourceBuffer
        const target = sbUtils.resolveSeekSegmentIndex(
          segments,
          sb,
          media.currentTime,
          lastAppendedSegIndex,
          movie.video,
          scanCursor
        )
        if (target !== nextSegIndex) {
          fetchAbort.abort()
          fetchAbort = new AbortController()
          nextSegIndex = target
        }
        if (nextSegIndex >= segments.length) {
          const canEnd = () => !isClosed() && nextSegIndex >= segments.length
          sbUtils.endMediaSourceWhenIdle(mediaSource, sb, lifecycle.signal, canEnd)
          return
        }
        pump()
      }

      const onSeeking = (): void => {
        if (isClosed() || !hasAppendedFirst || !sourceBuffer) {
          return
        }
        clearSeekTimer()
        if (sbUtils.bufferedAheadOf(sourceBuffer, media.currentTime) > 0.25) {
          applySeek()
          return
        }
        seekTimer = setTimeout(() => {
          seekTimer = null
          applySeek()
        }, SEEK_DEBOUNCE_MS)
      }

      // WebKit ManagedSourceBuffer fires bufferedchange when iOS evicts buffered ranges under pressure.
      const onBufferedChange = (event: Event): void => {
        if (!hasAppendedFirst || isClosed() || seekTimer !== null) {
          return
        }
        if (!sbUtils.hasRemovedBufferedRanges(event)) {
          return
        }
        if (pumping) {
          evictedWhilePumping = true
        } else {
          applySeek()
        }
      }

      const onSourceOpen = (): void => {
        if (isClosed() || sourceBuffer) {
          return
        }
        void (async () => {
          try {
            mediaSource.duration = movie.durationSec
            const sb = mediaSource.addSourceBuffer(movie.mimeCodec)
            sourceBuffer = sb
            sb.addEventListener('bufferedchange', onBufferedChange)
            const init = initSegment ?? buildFmp4InitSegment(movie)
            const seg0 = firstSegment ?? (await readSeg(0, 1, lifecycle.signal))
            initSegment = null
            firstSegment = null
            await appendBytes(sb, init)
            await appendBytes(sb, seg0)
            if (isClosed()) {
              return
            }
            hasAppendedFirst = true
            if (segments.length === 1) {
              sbUtils.endMediaSourceIfOpen(mediaSource, sb)
            } else if (media.seeking) {
              applySeek()
            } else if (!media.paused || needsPoster()) {
              pump()
            }
          } catch (error: unknown) {
            if (!cleaned && !failed) {
              failed = true
              if (hasAppendedFirst) {
                callbacks.onError(error)
              } else {
                callbacks.onFallback()
              }
            }
          }
        })()
      }

      const unbindListeners = sbUtils.bindMediaStreamListeners(mediaSource, media, {
        onSourceOpen,
        onStartStreaming: () => {
          streamingAllowed = true
          pump()
        },
        onEndStreaming: () => (streamingAllowed = false),
        onActivity: pump,
        onSeeking,
        onVisibility: () => (!isHiddenVideo() ? pump() : undefined)
      })
      media.src = blobUrl

      const cleanup = (): void => {
        if (cleaned) {
          return
        }
        cleaned = true
        clearSeekTimer()
        lifecycle.abort()
        fetchAbort.abort()
        sourceBuffer?.removeEventListener('bufferedchange', onBufferedChange)
        unbindListeners()
        media.pause()
        media.removeAttribute('src')
        media.load()
        URL.revokeObjectURL(blobUrl)
        if (activeCleanup === cleanup) {
          activeCleanup = null
        }
      }
      activeCleanup = cleanup
      return cleanup
    },
    dispose() {
      activeCleanup?.()
      if (!disposed) {
        disposed = true
        reader.clear()
      }
    }
  }
}
