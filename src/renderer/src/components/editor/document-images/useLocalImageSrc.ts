import { useCallback, useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react'
import { resolveImageAbsolutePath } from '../markdown/link-routing/markdown-preview-links'
import { readLocalImagePreview } from './local-image-src-reader'
import type { LocalFileAccess } from '../../../../../shared/file-access/local-file-access'
import {
  blobUrlCache,
  cacheLocalImageBlob,
  getLocalImageCacheGeneration,
  inFlightBlobUrlLoads,
  isImmutableLocalImageCacheKey,
  isPendingLocalImageRevocation,
  unpinLocalImageCache,
  subscribeToLocalImageCacheInvalidation as onImageCacheInvalidated,
  subscribeToLocalImageCacheKey
} from './local-image-src-cache'
import { pinLocalImageCacheKey as pinLocalImageCache } from './local-image-cache-pinning'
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
  pinLocalImageRuntimeContext,
  unpinnedLocalImageEnvironmentId,
  type LocalImageRuntimeContext
} from './local-image-src-path'
import { readBrowserAttachmentFile } from '@/lib/files/drop/browser-attachment-files'
import {
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentRevisionsPublished
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'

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

const noopSubscribe = (): (() => void) => () => {}

/** `useLocalImageSrc`, plus whether its source belongs to the current read: while a reread is
 *  pending, `src` keeps the previous URL only if it is still within its revocation grace window. */
export function useLocalImageSrcResult(
  rawSrc: string | undefined,
  filePath: string,
  connectionId?: string | null,
  runtimeContext?: LocalImageRuntimeContext | null,
  access?: LocalFileAccess,
  retryKey?: number
): { src: string | undefined; status: LocalImageSrcStatus } {
  // Read live: a pane hidden by <Activity> drops its listener and would come back on a stale generation.
  const generation = useSyncExternalStore(onImageCacheInvalidated, getLocalImageCacheGeneration)
  const unpinnedEnvId = unpinnedLocalImageEnvironmentId(runtimeContext)
  const implicitRevision = useSyncExternalStore(
    unpinnedEnvId ? onRuntimeEnvironmentRevisionsPublished : noopSubscribe,
    () => (unpinnedEnvId ? getRuntimeEnvironmentRevision(unpinnedEnvId) : undefined)
  )
  const effectiveRuntimeContext =
    unpinnedEnvId && runtimeContext && implicitRevision !== undefined
      ? { ...runtimeContext, expectedEnvironmentPairingRevision: implicitRevision }
      : runtimeContext
  const externalSrc =
    rawSrc && effectiveRuntimeContext !== null && isExternalUrl(rawSrc) ? rawSrc : undefined
  // Key leases by semantic identity; equal rebuilt context objects must not revoke a still-displayed image URL.
  const cacheKey = getLocalImageSrcCacheKey(
    rawSrc,
    filePath,
    connectionId,
    effectiveRuntimeContext,
    access
  )
  const readImage = useEffectEvent((): Promise<string | null> => {
    if (rawSrc && readBrowserAttachmentFile(rawSrc)) {
      return loadLocalImageAbsolutePath(rawSrc)
    }
    const absolutePath = rawSrc ? resolveImageAbsolutePath(rawSrc, filePath) : null
    return absolutePath
      ? loadLocalImageAbsolutePath(absolutePath, connectionId, effectiveRuntimeContext, access)
      : Promise.resolve(null)
  })

  useEffect(() => {
    if (!cacheKey) {
      return
    }
    pinLocalImageCache(cacheKey)
    return () => unpinLocalImageCache(cacheKey)
  }, [cacheKey])

  const [display, setDisplay] = useState<{ key: string; url: string } | undefined>(() => {
    const cached = !externalSrc && cacheKey ? blobUrlCache.get(cacheKey) : undefined
    return cached && cacheKey ? { key: cacheKey, url: cached } : undefined
  })
  const [outcome, setOutcome] = useState<LocalImageSrcOutcome | undefined>(() =>
    !externalSrc && cacheKey && blobUrlCache.has(cacheKey)
      ? { key: cacheKey, generation, found: true }
      : undefined
  )

  useEffect(() => {
    if (externalSrc || !cacheKey) {
      setDisplay(undefined)
      return
    }
    const cached = blobUrlCache.get(cacheKey)
    if (cached) {
      setDisplay({ key: cacheKey, url: cached })
      setOutcome({ key: cacheKey, generation, found: true })
      return
    }

    let cancelled = false
    const effectGeneration = generation
    const settle = (url: string | null): void => {
      const current = getLocalImageCacheGeneration() === effectGeneration
      setDisplay(current && url ? { key: cacheKey, url } : undefined)
      // A read from a superseded generation decides nothing; the rerun for the new one does.
      setOutcome({ key: cacheKey, generation: effectGeneration, found: current && Boolean(url) })
    }
    readImage()
      .then((url) => {
        if (!cancelled) {
          settle(url)
        }
      })
      .catch(() => {
        if (!cancelled) {
          settle(null)
        }
      })

    return () => {
      cancelled = true
    }
  }, [cacheKey, externalSrc, generation, retryKey])

  const subscribeKey = useCallback(
    (listener: () => void) =>
      !externalSrc && cacheKey ? subscribeToLocalImageCacheKey(cacheKey, listener) : () => {},
    [cacheKey, externalSrc]
  )
  const keySubscribe = !externalSrc && cacheKey ? subscribeKey : noopSubscribe
  const cachedSrc = useSyncExternalStore(keySubscribe, () =>
    !externalSrc && cacheKey ? blobUrlCache.get(cacheKey) : undefined
  )
  if (
    cachedSrc &&
    cacheKey &&
    (display?.key !== cacheKey ||
      display.url !== cachedSrc ||
      outcome?.key !== cacheKey ||
      outcome.generation !== generation ||
      !outcome.found)
  ) {
    setDisplay({ key: cacheKey, url: cachedSrc })
    setOutcome({ key: cacheKey, generation, found: true })
  }
  const retainedSrc = useSyncExternalStore(keySubscribe, () =>
    !externalSrc &&
    !cachedSrc &&
    cacheKey &&
    display?.key === cacheKey &&
    isPendingLocalImageRevocation(display.url)
      ? display.url
      : undefined
  )
  const status = localImageSrcStatus({
    external: Boolean(externalSrc),
    cacheKey,
    outcome,
    generation,
    owned: Boolean(cachedSrc)
  })
  return { src: externalSrc ?? cachedSrc ?? retainedSrc, status }
}

/** Load through the same IPC/blob cache outside React, including ProseMirror node views. */
export async function loadLocalImageSrc(
  rawSrc: string,
  filePath: string,
  connectionId?: string | null,
  runtimeContext?: LocalImageRuntimeContext | null,
  access?: LocalFileAccess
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

  const absolutePath = resolveImageAbsolutePath(rawSrc, filePath)
  if (!absolutePath) {
    return null
  }

  const cacheKey = getLocalImageCacheKey(absolutePath, connectionId, runtimeContext, access)
  const cached = blobUrlCache.get(cacheKey)
  if (cached) {
    return cached
  }

  return loadLocalImageAbsolutePath(absolutePath, connectionId, runtimeContext, access)
}

export function loadLocalImageAbsolutePath(
  absolutePath: string,
  connectionId?: string | null,
  runtimeContext?: LocalImageRuntimeContext | null,
  access?: LocalFileAccess
): Promise<string | null> {
  if (runtimeContext === null) {
    return Promise.resolve(null)
  }
  const effectiveRuntimeContext = pinLocalImageRuntimeContext(runtimeContext)
  const cacheKey = getLocalImageCacheKey(
    absolutePath,
    connectionId,
    effectiveRuntimeContext,
    access
  )
  const cached = blobUrlCache.get(cacheKey)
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
    return inFlight
  }

  const readGeneration = getLocalImageCacheGeneration()
  const unpinnedEnvId = unpinnedLocalImageEnvironmentId(effectiveRuntimeContext)
  const superseded = () =>
    (getLocalImageCacheGeneration() !== readGeneration &&
      !isImmutableLocalImageCacheKey(cacheKey)) ||
    (unpinnedEnvId !== undefined && getRuntimeEnvironmentRevision(unpinnedEnvId) !== undefined)
  const loadPromise = enqueueLocalImageLoad(
    () =>
      readLocalImagePreview(absolutePath, connectionId, effectiveRuntimeContext, access).then(
        async (result) => {
          if (superseded()) {
            return null
          }
          const hasBinaryBytes = Boolean(result.binaryBytes && result.binaryBytes.byteLength > 0)
          if (!result.isBinary || (!result.content && !hasBinaryBytes)) {
            logLocalImageReadFailure(cacheKey, absolutePath, 'not-an-image')
            return null
          }
          const blob = await decodeLocalImageForCache(cacheKey, result, superseded)
          if (!blob) {
            return null
          }
          const url = URL.createObjectURL(blob)
          const byteLength = blob.size
          if (superseded()) {
            URL.revokeObjectURL(url)
            return null
          }
          return cacheLocalImageBlob(cacheKey, url, byteLength) ? url : null
        }
      ),
    superseded
  )
    .catch((error: unknown) => {
      logLocalImageReadFailure(cacheKey, absolutePath, 'read-error', error)
      return null
    })
    .finally(() => {
      if (inFlightBlobUrlLoads.get(cacheKey) === loadPromise) {
        inFlightBlobUrlLoads.delete(cacheKey)
      }
    })
  inFlightBlobUrlLoads.set(cacheKey, loadPromise)
  return loadPromise
}

export function acquireLocalImageSrcLease(
  rawSrc: string | undefined,
  filePath: string,
  connectionId?: string | null,
  runtimeContext?: LocalImageRuntimeContext | null,
  access?: LocalFileAccess
): (() => void) | undefined {
  const key = getLocalImageSrcCacheKey(rawSrc, filePath, connectionId, runtimeContext, access)
  if (!key) {
    return undefined
  }
  pinLocalImageCache(key)
  return () => unpinLocalImageCache(key)
}
