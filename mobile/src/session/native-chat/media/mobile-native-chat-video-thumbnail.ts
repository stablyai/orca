import { useEffect, useState } from 'react'
import { PrioritySemaphore } from '../../../../../src/shared/concurrency/priority-semaphore'
import {
  mobileFileMediaIdentityKey,
  mobileFileMediaPath,
  type MobileFileMedia
} from '../../../files/media/mobile-file-media'
import { openMobileFileMediaRangeSource } from '../../../files/media/mobile-file-media-range-source'
import { createMobileMediaSink } from '../../../files/media/mobile-media-preview-cache'
import {
  isProgressiveMp4Candidate,
  prepareProgressiveMp4Stream
} from '../../../files/media/mobile-progressive-media-source'
import { refreshTerminalArtifactSourceAfterGrantFailure } from '../../../files/terminal-artifacts/mobile-terminal-artifact-grant-refresh'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

const THUMBNAIL_MAX_WIDTH = 640
const THUMBNAIL_TIMEOUT_MS = 15_000
const MAX_CACHED_THUMBNAILS = 20

// One at a time, so a reply full of clips never crowds the connection.
const thumbnailReads = new PrioritySemaphore(1)
const thumbnailsByClient = new WeakMap<RpcClient, Map<string, string>>()

function drawFrame(video: HTMLVideoElement): string | null {
  const scale = Math.min(1, THUMBNAIL_MAX_WIDTH / video.videoWidth)
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(video.videoWidth * scale)
  canvas.height = Math.round(video.videoHeight * scale)
  const context = canvas.getContext('2d')
  if (!context || canvas.width === 0 || canvas.height === 0) {
    return null
  }
  context.drawImage(video, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.7)
}

/** The first frame `attach` loads, or null when the phone can't show one. */
function firstFrame(
  attach: (video: HTMLVideoElement, fail: () => void) => () => void,
  signal: AbortSignal
): Promise<string | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'
    let detach = (): void => {}
    const settle = (frame: string | null): void => {
      signal.removeEventListener('abort', fail)
      video.onloadeddata = null
      video.onseeked = null
      video.onerror = null
      detach()
      resolve(frame)
    }
    const fail = (): void => settle(null)
    signal.addEventListener('abort', fail, { once: true })
    const draw = (): void => settle(drawFrame(video))
    // WebKit draws black until the `#t=` seek lands.
    video.onloadeddata = () => {
      if (video.seeking) {
        video.onseeked = draw
      } else {
        draw()
      }
    }
    video.onerror = fail
    detach = attach(video, fail)
  })
}

/** Reads only an MP4/MOV's index and first segment; other formats would need the whole file. */
async function readThumbnail(
  client: RpcClient,
  media: MobileFileMedia,
  signal: AbortSignal
): Promise<string | null> {
  const source = await openMobileFileMediaRangeSource(
    client,
    media.source === 'terminalArtifact'
      ? { source: 'terminalArtifact', artifact: media.artifact }
      : media,
    signal,
    (artifact, refusal, refreshSignal) =>
      refreshTerminalArtifactSourceAfterGrantFailure(client, artifact, refusal, {
        refreshGrant: true,
        signal: refreshSignal
      })
  )
  if (source.size <= source.chunkSize * 2) {
    const sink = createMobileMediaSink(mobileFileMediaPath(media), media.mimeType)
    try {
      const uri = await source.downloadAll(sink, signal, () => {})
      return await firstFrame((video) => {
        video.src = `${uri}#t=0.001`
        return () => video.removeAttribute('src')
      }, signal)
    } finally {
      sink.dispose()
    }
  }
  const stream = await prepareProgressiveMp4Stream({
    fileSize: source.size,
    chunkSize: source.chunkSize,
    readChunk: source.readChunk,
    signal
  })
  try {
    return stream
      ? await firstFrame(
          (video, fail) => stream.attach(video, { onError: fail, onFallback: fail }),
          signal
        )
      : null
  } finally {
    stream?.dispose()
  }
}

async function cacheThumbnail(
  client: RpcClient,
  media: MobileFileMedia,
  key: string,
  controller: AbortController
): Promise<string | null> {
  const release = await thumbnailReads.acquire(0, controller.signal)
  const timer = setTimeout(() => controller.abort(), THUMBNAIL_TIMEOUT_MS)
  try {
    const uri = await readThumbnail(client, media, controller.signal)
    if (uri) {
      const held = thumbnailsByClient.get(client) ?? new Map<string, string>()
      thumbnailsByClient.set(client, held.set(key, uri))
      const oldest = held.keys().next().value
      if (held.size > MAX_CACHED_THUMBNAILS && oldest !== undefined) {
        held.delete(oldest)
      }
    }
    return uri
  } finally {
    clearTimeout(timer)
    release()
  }
}

/** A video's first frame as an image URI; null until it is read, and for files without a cheap one. */
export function useMobileNativeChatVideoThumbnail(
  client: RpcClient,
  media: MobileFileMedia | null
): string | null {
  const key = media ? mobileFileMediaIdentityKey(media) : ''
  const wanted =
    media !== null &&
    media.mimeType.startsWith('video/') &&
    isProgressiveMp4Candidate(media.mimeType)
  const [read, setRead] = useState<{ key: string; uri: string } | null>(null)
  const cached = thumbnailsByClient.get(client)?.get(key)
  useEffect(() => {
    if (!wanted || !media || cached) {
      return
    }
    const controller = new AbortController()
    void cacheThumbnail(client, media, key, controller).then(
      (uri) => {
        if (uri && !controller.signal.aborted) {
          setRead({ key, uri })
        }
      },
      () => undefined
    )
    return () => controller.abort()
    // `key` identifies `media`; a renewed grant must not reread it.
  }, [client, key, wanted])
  return cached ?? (read?.key === key ? read.uri : null)
}
