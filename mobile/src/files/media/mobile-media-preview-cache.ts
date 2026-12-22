import { playableBrowserMediaMimeType } from '../../../../src/shared/file-preview/media-mime-types'
import { hasPngDimensionsHeader } from '../../../../src/shared/file-preview/raster-image-dimensions'
import { assertRasterImagePreviewWithinLimits } from '../../../../src/shared/file-preview/raster-image-preview-limits'
import type { MobileFilePreviewRpcSender } from '../preview/mobile-file-preview-operations'
import type { MobileMediaSink, MobileMediaStat } from './mobile-file-media-download'
import { clientToken } from '../../transport/rpc/rpc-client-token'

const MOBILE_MEDIA_CACHE_MAX_BYTES = 24 * 1024 * 1024
const MOBILE_MEDIA_CACHE_MAX_ENTRY_BYTES = 16 * 1024 * 1024

type CachedMediaEntry = {
  readonly key: string
  readonly stat: MobileMediaStat
  readonly uri: string
  refs: number
  evicted: boolean
}

export type AcquiredCachedMobileMedia = {
  readonly uri: string
  readonly release: () => void
}

const cachedMedia = new Map<string, CachedMediaEntry>()
let totalCachedBytes = 0

// The page's CSP blocks fetching blob URLs, so readers take the blob itself.
const blobsByUri = new Map<string, Blob>()

function revokeMediaUri(uri: string): void {
  URL.revokeObjectURL(uri)
  blobsByUri.delete(uri)
}

function scopedKey(client: MobileFilePreviewRpcSender, mediaKey: string): string {
  return `${clientToken(client)}\0${mediaKey}`
}

function evictEntry(entry: CachedMediaEntry): void {
  if (cachedMedia.get(entry.key) === entry) {
    cachedMedia.delete(entry.key)
    totalCachedBytes -= entry.stat.size
  }
  entry.evicted = true
  if (entry.refs === 0) {
    revokeMediaUri(entry.uri)
  }
}

function acquire(entry: CachedMediaEntry): AcquiredCachedMobileMedia {
  entry.refs += 1
  let released = false
  return {
    uri: entry.uri,
    release: () => {
      if (released) {
        return
      }
      released = true
      entry.refs -= 1
      if (entry.refs === 0 && entry.evicted) {
        revokeMediaUri(entry.uri)
      }
    }
  }
}

/** Return a ref-counted cached Blob URI when stat (including ctime) confirms the file is unchanged. */
export function lookupCachedMobileMediaUri(
  client: MobileFilePreviewRpcSender,
  mediaKey: string,
  stat: MobileMediaStat
): AcquiredCachedMobileMedia | null {
  const key = scopedKey(client, mediaKey)
  const entry = cachedMedia.get(key)
  if (!entry) {
    return null
  }
  // Require ctime so hosts omitting change time never serve stale same-size bytes.
  if (
    stat.ctime !== undefined &&
    entry.stat.size === stat.size &&
    entry.stat.mtime === stat.mtime &&
    entry.stat.ctime === stat.ctime
  ) {
    cachedMedia.delete(key)
    cachedMedia.set(key, entry)
    return acquire(entry)
  }
  evictEntry(entry)
  return null
}

/** Cache a newly downloaded Blob URI within byte bounds, returning a ref-counted handle if cached. */
export function rememberCachedMobileMediaUri(
  client: MobileFilePreviewRpcSender,
  mediaKey: string,
  stat: MobileMediaStat,
  uri: string
): AcquiredCachedMobileMedia | null {
  if (
    stat.ctime === undefined ||
    stat.size <= 0 ||
    stat.size > MOBILE_MEDIA_CACHE_MAX_ENTRY_BYTES
  ) {
    return null
  }
  const key = scopedKey(client, mediaKey)
  const existing = cachedMedia.get(key)
  if (existing) {
    evictEntry(existing)
  }
  const entry: CachedMediaEntry = {
    key,
    stat: { size: stat.size, mtime: stat.mtime, ctime: stat.ctime },
    uri,
    refs: 0,
    evicted: false
  }
  cachedMedia.set(key, entry)
  totalCachedBytes += entry.stat.size
  const handle = acquire(entry)
  if (totalCachedBytes > MOBILE_MEDIA_CACHE_MAX_BYTES) {
    for (const oldest of cachedMedia.values()) {
      if (totalCachedBytes <= MOBILE_MEDIA_CACHE_MAX_BYTES) {
        break
      }
      if (oldest === entry) {
        continue
      }
      evictEntry(oldest)
    }
  }
  return handle
}

export function mobileMediaBlob(uri: string): Blob | undefined {
  return blobsByUri.get(uri)
}

export function createMobileMediaSink(_relativePath: string, mimeType: string): MobileMediaSink {
  let parts: Uint8Array<ArrayBuffer>[] = []
  let uri: string | null = null
  const blobType = playableBrowserMediaMimeType(mimeType)
  return {
    append: (bytes) => {
      // Reuse standalone ArrayBuffer views directly instead of copying every chunk a second time.
      parts.push(
        bytes.buffer instanceof ArrayBuffer &&
          bytes.byteOffset === 0 &&
          bytes.byteLength === bytes.buffer.byteLength
          ? new Uint8Array(bytes.buffer, 0, bytes.byteLength)
          : new Uint8Array(bytes)
      )
    },
    finish: () => {
      const blob = new Blob(parts, { type: blobType })
      uri = URL.createObjectURL(blob)
      blobsByUri.set(uri, blob)
      parts = []
      return uri
    },
    dispose: () => {
      if (uri) {
        revokeMediaUri(uri)
        uri = null
      }
      parts = []
    }
  }
}

export function assertMobileImagePreviewWithinLimits(
  header: readonly Uint8Array[],
  headerBytes: number,
  mimeType: string
): void {
  const first = header[0]
  // Other formats may need later chunks, including JPEG metadata and embedded icons.
  if (first && (header.length === 1 || hasPngDimensionsHeader(first))) {
    assertRasterImagePreviewWithinLimits(first, mimeType)
    return
  }
  const joined = new Uint8Array(headerBytes)
  let at = 0
  for (const bytes of header) {
    joined.set(bytes, at)
    at += bytes.length
  }
  assertRasterImagePreviewWithinLimits(joined, mimeType)
}
