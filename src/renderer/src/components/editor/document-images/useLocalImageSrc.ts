import { useCallback, useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react'
import { readLocalImagePreview } from './local-image-src-reader'
import type { LocalFileAccess } from '../../../../../shared/file-access/local-file-access'
import {
  beginLocalImageRead,
  blobUrlCache,
  cacheLocalImageBlob,
  finishLocalImageRead,
  getCachedLocalImageBytes,
  getCurrentLocalImageUrl,
  getLocalImageCacheGeneration,
  getLocalImageRetryRevision,
  inFlightBlobUrlLoads,
  isPendingLocalImageRevocation,
  retryLocalImage,
  touchLocalImageCache,
  unpinLocalImageCache,
  subscribeToLocalImageCacheInvalidation as onImageCacheInvalidated,
  subscribeToLocalImageCacheKey
} from './local-image-src-cache'
import {
  isLocalImageCacheKeyPinned,
  pinLocalImageCacheKey as pinLocalImageCache
} from './local-image-cache-pinning'
import { hasLocalImageCacheKeyListeners } from './local-image-cache-key-listeners'
import {
  classifyChatImageReadError,
  observeRemoteOutcome,
  type ChatImageOutcomeKey
} from '@/diagnostics/telemetry/remote-outcome-telemetry'
import { findMatchingLocalImageUrl, reclaimLocalImageUrl } from './local-image-blob-revocation'
import { decodeLocalImageForCache } from './local-image-blob-decode'
import { enqueueLocalImageLoad } from './local-image-load-queue'
import {
  localImageSrcStatus,
  logLocalImageReadFailure,
  type LocalImageSrcOutcome,
  type LocalImageSrcStatus
} from './local-image-src-status'
import {
  getLocalImageCacheKey,
  getLocalImageSrcCacheKey,
  isExternalUrl,
  resolveLocalImagePaths,
  type LocalImageRuntimeContext
} from './local-image-src-path'
import { readBrowserAttachmentFile } from '@/lib/files/drop/browser-attachment-files'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

export {
  getLocalImageCacheKey,
  getLocalImageSrcCacheKey,
  isExternalUrl,
  type LocalImageRuntimeContext
}

/** Resolve local images through IPC/blob URLs and revalidate on refocus; external URLs pass through. */
export function useLocalImageSrc(
  rawSrc: string | undefined,
  filePath: string,
  connectionId?: string | null,
  runtimeContext?: LocalImageRuntimeContext | null,
  access?: LocalFileAccess,
  retryKey?: number
): string | undefined {
  return useLocalImageSrcResult(rawSrc, filePath, connectionId, runtimeContext, access, retryKey)
    .src
}

/** `useLocalImageSrc`, plus whether its source belongs to the current read: while a reread is
 *  pending, `src` keeps the previous URL only if it is still within its revocation grace window. */
export function useLocalImageSrcResult(
  rawSrc: string | undefined,
  filePath: string,
  connectionId?: string | null,
  runtimeContext?: LocalImageRuntimeContext | null,
  access?: LocalFileAccess,
  retryKey?: number,
  previewSrc?: string
): {
  src: string | undefined
  status: LocalImageSrcStatus
  cacheKey: string | null
  retry: () => void
} {
  // Read live: a pane hidden by <Activity> drops its listener and would come back on a stale generation.
  const generation = useSyncExternalStore(onImageCacheInvalidated, getLocalImageCacheGeneration)
  const externalSrc =
    rawSrc && runtimeContext !== null && isExternalUrl(rawSrc) ? rawSrc : undefined
  // Key leases by semantic identity; equal rebuilt context objects must not revoke a still-displayed image URL.
  const cacheKey = getLocalImageSrcCacheKey(rawSrc, filePath, connectionId, runtimeContext, access)
  const subscribeKey = useCallback(
    (listener: () => void) =>
      !externalSrc && cacheKey ? subscribeToLocalImageCacheKey(cacheKey, listener) : () => {},
    [cacheKey, externalSrc]
  )
  const keySubscribe = !externalSrc && cacheKey ? subscribeKey : subscribeToNothing
  const retryRevision = useSyncExternalStore(keySubscribe, () =>
    cacheKey ? getLocalImageRetryRevision(cacheKey) : 0
  )
  const cachedSrc = useSyncExternalStore(keySubscribe, () =>
    !externalSrc && cacheKey ? blobUrlCache.get(cacheKey) : undefined
  )
  const readImage = useEffectEvent(async (): Promise<string | null> =>
    rawSrc
      ? loadLocalImageSrcInternal(rawSrc, filePath, connectionId, runtimeContext, access, true)
      : null
  )

  useEffect(() => {
    if (!cacheKey) {
      return
    }
    touchLocalImageCache(cacheKey)
    pinLocalImageCache(cacheKey)
    return () => unpinLocalImageCache(cacheKey)
  }, [cacheKey])

  const [outcome, setOutcome] = useState<LocalImageSrcOutcome | undefined>(() =>
    cachedSrc && cacheKey ? { key: cacheKey, generation, retryRevision, url: cachedSrc } : undefined
  )

  useEffect(() => {
    if (externalSrc || !cacheKey) {
      setOutcome(undefined)
      return
    }
    if (getCurrentLocalImageUrl(cacheKey)) {
      return
    }

    let cancelled = false
    const settle = (url: string | null): void => {
      if (
        cancelled ||
        generation !== getLocalImageCacheGeneration() ||
        retryRevision !== getLocalImageRetryRevision(cacheKey)
      ) {
        return
      }
      // Remember a failed key so Retry cannot restore a borrowed preview.
      setOutcome({ key: cacheKey, generation, retryRevision, url: url ?? undefined })
    }
    void readImage().then(settle, () => settle(null))

    return () => {
      cancelled = true
    }
  }, [cacheKey, externalSrc, generation, retryKey, retryRevision])

  if (
    cachedSrc &&
    cacheKey &&
    (outcome?.key !== cacheKey ||
      outcome.url !== cachedSrc ||
      outcome.generation !== generation ||
      outcome.retryRevision !== retryRevision)
  ) {
    setOutcome({ key: cacheKey, generation, retryRevision, url: cachedSrc })
  }
  const status = localImageSrcStatus({
    external: Boolean(externalSrc),
    cacheKey,
    outcome,
    generation,
    retryRevision,
    owned: Boolean(cachedSrc)
  })
  // A viewer opened mid-reread can borrow its tile's URL until this read settles.
  const previousSrc = outcome?.key === cacheKey ? outcome.url : previewSrc
  const retainedSrc = useSyncExternalStore(keySubscribe, () =>
    status === 'loading' &&
    cacheKey &&
    previousSrc &&
    isPendingLocalImageRevocation(previousSrc, cacheKey)
      ? previousSrc
      : undefined
  )
  const retry = (): void => {
    if (cacheKey) {
      retryLocalImage(cacheKey, cachedSrc)
    }
  }
  return { src: externalSrc ?? cachedSrc ?? retainedSrc, status, cacheKey, retry }
}

// Tile-initiated chat reads can skip queued work if unmounted before dispatch; imperative callers clear this.
const abandonableQueuedLoads = new WeakSet<Promise<string | null>>()

/** Load through the same IPC/blob cache outside React, including ProseMirror node views. */
export async function loadLocalImageSrc(
  rawSrc: string,
  filePath: string,
  connectionId?: string | null,
  runtimeContext?: LocalImageRuntimeContext | null,
  access?: LocalFileAccess
): Promise<string | null> {
  return loadLocalImageSrcInternal(rawSrc, filePath, connectionId, runtimeContext, access, false)
}

async function loadLocalImageSrcInternal(
  rawSrc: string,
  filePath: string,
  connectionId: string | null | undefined,
  runtimeContext: LocalImageRuntimeContext | null | undefined,
  access: LocalFileAccess | undefined,
  abandonWhenUnused: boolean
): Promise<string | null> {
  if (readBrowserAttachmentFile(rawSrc)) {
    return loadLocalImageAbsolutePath(rawSrc)
  }
  if (isExternalUrl(rawSrc)) {
    return rawSrc
  }
  if (runtimeContext === null) {
    return null
  }

  const paths = resolveLocalImagePaths(rawSrc, filePath, runtimeContext)
  if (!paths) {
    return null
  }
  return loadLocalImageAbsolutePathInternal(
    paths.absolutePath,
    connectionId,
    runtimeContext,
    access,
    paths.rootPath,
    abandonWhenUnused
  )
}

export function loadLocalImageAbsolutePath(
  absolutePath: string,
  connectionId?: string | null,
  runtimeContext?: LocalImageRuntimeContext | null,
  access?: LocalFileAccess,
  rootPath?: string | null
): Promise<string | null> {
  return loadLocalImageAbsolutePathInternal(
    absolutePath,
    connectionId,
    runtimeContext,
    access,
    rootPath,
    false
  )
}

function loadLocalImageAbsolutePathInternal(
  absolutePath: string,
  connectionId: string | null | undefined,
  runtimeContext: LocalImageRuntimeContext | null | undefined,
  access: LocalFileAccess | undefined,
  rootPath: string | null | undefined,
  abandonWhenUnused: boolean
): Promise<string | null> {
  if (runtimeContext === null) {
    return Promise.resolve(null)
  }
  const cacheKey = getLocalImageCacheKey(
    absolutePath,
    connectionId,
    runtimeContext,
    access,
    rootPath
  )
  const cached = getCurrentLocalImageUrl(cacheKey)
  if (cached) {
    return Promise.resolve(cached)
  }

  const browserFile = readBrowserAttachmentFile(absolutePath)
  if (browserFile) {
    const url = URL.createObjectURL(browserFile)
    return Promise.resolve(cacheLocalImageBlob(cacheKey, url, browserFile.size) ? url : null)
  }

  const inFlight = inFlightBlobUrlLoads.get(cacheKey)
  if (inFlight) {
    if (!abandonWhenUnused) {
      abandonableQueuedLoads.delete(inFlight)
    }
    return inFlight
  }

  const trackRemoteChatRead =
    access?.kind === 'chat-image' &&
    (runtimeContext?.target.kind === 'environment' ||
      Boolean(runtimeContext?.connectionId ?? connectionId))
  const recordOutcome = (key: ChatImageOutcomeKey): void => {
    if (trackRemoteChatRead && typeof window !== 'undefined') {
      observeRemoteOutcome(key)
    }
  }

  // Every invalidation drops the reads it makes stale; the queue may ask before this one is stored.
  let loadPromise: Promise<string | null> | undefined = undefined
  const superseded = () =>
    loadPromise !== undefined && inFlightBlobUrlLoads.get(cacheKey) !== loadPromise
  const skippedAtDispatch = () =>
    superseded() ||
    (loadPromise !== undefined &&
      abandonableQueuedLoads.has(loadPromise) &&
      !hasLocalImageCacheKeyListeners(cacheKey) &&
      !isLocalImageCacheKeyPinned(cacheKey))
  loadPromise = enqueueLocalImageLoad(() => {
    beginLocalImageRead(cacheKey)
    return readLocalImagePreview(absolutePath, connectionId, runtimeContext, access, rootPath).then(
      async (result) => {
        if (superseded()) {
          return null
        }
        const hasBinaryBytes = Boolean(result.binaryBytes && result.binaryBytes.byteLength > 0)
        if (!result.isBinary || (!result.content && !hasBinaryBytes)) {
          logLocalImageReadFailure(cacheKey, absolutePath, 'not-an-image')
          recordOutcome('chat_image_failed_not_an_image')
          return null
        }
        const blob = await decodeLocalImageForCache(cacheKey, result, superseded)
        if (!blob) {
          if (!superseded()) {
            recordOutcome('chat_image_failed_too_large')
          }
          return null
        }
        const cachedUrl = blobUrlCache.get(cacheKey)
        const match = await findMatchingLocalImageUrl(
          cacheKey,
          blob,
          superseded,
          cachedUrl
            ? { key: cacheKey, url: cachedUrl, bytes: getCachedLocalImageBytes(cacheKey) ?? 0 }
            : undefined
        )
        if (superseded()) {
          return null
        }
        const url =
          match && (match === blobUrlCache.get(cacheKey) || reclaimLocalImageUrl(cacheKey, match))
            ? match
            : URL.createObjectURL(blob)
        if (cacheLocalImageBlob(cacheKey, url, blob.size)) {
          recordOutcome('chat_image_loaded')
          return url
        }
        recordOutcome('chat_image_failed_too_large')
        return null
      }
    )
  }, skippedAtDispatch)
    .catch((error: unknown) => {
      logLocalImageReadFailure(cacheKey, absolutePath, 'read-error', error)
      if (!superseded()) {
        recordOutcome(classifyChatImageReadError(error))
      }
      return null
    })
    .then((url) => {
      if (inFlightBlobUrlLoads.get(cacheKey) === loadPromise) {
        finishLocalImageRead(cacheKey, url)
      }
      return url
    })
  if (abandonWhenUnused && access?.kind === 'chat-image') {
    abandonableQueuedLoads.add(loadPromise)
  }
  inFlightBlobUrlLoads.set(cacheKey, loadPromise)
  return loadPromise
}

export function acquireLocalImageSrcLease(
  rawSrc: string | undefined,
  filePath: string,
  connectionId?: string | null,
  runtimeContext?: LocalImageRuntimeContext | null,
  access?: LocalFileAccess,
  onRereadNeeded?: (cachedSrc: string | undefined) => void
): (() => void) | undefined {
  const key = getLocalImageSrcCacheKey(rawSrc, filePath, connectionId, runtimeContext, access)
  if (!key) {
    return undefined
  }
  touchLocalImageCache(key)
  pinLocalImageCache(key)
  const revision = getLocalImageRetryRevision(key)
  const unsubscribe =
    onRereadNeeded &&
    subscribeToLocalImageCacheKey(key, () => {
      if (getLocalImageRetryRevision(key) !== revision) {
        onRereadNeeded(blobUrlCache.get(key))
      }
    })
  return () => {
    unsubscribe?.()
    unpinLocalImageCache(key)
  }
}
