import {
  decodeDeviceStoreValue,
  encodeDeviceStoreValue
} from '../../device-store/device-store-value-codec'
import { draftTextHash, durableDraftRowKey } from '../../drafts/durable-draft-rows'
import type { PageDeviceStore } from '../../mobile-web-shell/bridge/page-storage/page-device-store'
import { normalizeMobileClipboardImageBase64 } from './mobile-clipboard-image'

// Keys and values of the phone's image cache in the device store's `cache` table, which the OS may purge.

// 480 KiB canonical base64 = 360 KiB raw: under the store's 512 KiB value cap and the bridge frame.
export const LOCAL_IMAGE_CACHE_CHUNK_BASE64_CHARS = 480 * 1024
// Covers every fitted image (5 MiB base64) and moderate pass-through ones, never a quarter of the host's cache.
export const MAX_SINGLE_CACHED_IMAGE_BASE64_CHARS = 8 * 1024 * 1024
export const LOCAL_IMAGE_CACHE_MAX_IMAGES = 40
export const LOCAL_IMAGE_CACHE_MAX_BYTES = 32 * 1024 * 1024
export const LOCAL_IMAGE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
export const LOCAL_IMAGE_CACHE_SWEEP_GRACE_MS = 5 * 60 * 1000

const MAX_STORE_KEY_CHARS = 512
const CACHE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
const INDEX_KEY_PREFIX = 'imgcache:v1:index:'

export type LocalImageCacheManifest = {
  readonly v: 1
  readonly ownerKey: string
  readonly mime: string
  readonly byteLength: number
  readonly chunkCount: number
  readonly thumbnailUri: string
  readonly createdAt: number
}

export type LocalImageCacheIndexEntry = {
  readonly id: string
  readonly bytes: number
  readonly chunkCount: number
  readonly createdAt: number
}

export type LocalImageCacheSaveInput = {
  readonly ownerKey: string
  readonly base64: string
  readonly mime: string
  readonly thumbnailUri: string
}

export type LocalImageCacheSaveResult =
  | { readonly ok: true; readonly cacheId: string; readonly durable: boolean }
  | { readonly ok: false; readonly reason: 'over-budget' | 'too-large' | 'invalid' }

export type LocalImageCacheReadResult =
  | {
      readonly status: 'ok'
      readonly mime: string
      readonly base64: string
      readonly thumbnailUri: string
    }
  | { readonly status: 'missing' }
  | { readonly status: 'unavailable' }

export type LocalImageCacheManifestReadResult =
  | { readonly status: 'ok'; readonly manifest: LocalImageCacheManifest }
  | { readonly status: 'missing' }
  | { readonly status: 'unavailable' }

export type LocalImageCacheHostHooks = {
  /** Cache ids a live draft, in-flight send or queued send of this owner still holds. */
  readonly getActiveCacheIds: (ownerKey: string) => ReadonlySet<string>
  /** The owner's saved drafts are in, so an unreferenced entry really is an orphan. */
  readonly isOwnerLoaded: (ownerKey: string) => boolean
}

export function isValidLocalImageCacheId(value: unknown): value is string {
  return typeof value === 'string' && CACHE_ID_PATTERN.test(value)
}

// Only three-part tab scopes (`hostId\0worktreeId\0tabId`) own a saved draft row; any other scope uploads directly.
export function localImageCacheOwnerKeyFromScope(scope: string | null | undefined): string | null {
  const [hostId, worktreeId, tabId, ...rest] = scope?.split('\0') ?? []
  return hostId && worktreeId && tabId && rest.length === 0
    ? durableDraftRowKey('chat', worktreeId, '')
    : null
}

export function localImageCacheIndexKey(ownerKey: string): string {
  const key = `${INDEX_KEY_PREFIX}${ownerKey}`
  return key.length <= MAX_STORE_KEY_CHARS ? key : `${INDEX_KEY_PREFIX}#${draftTextHash(ownerKey)}`
}

export function localImageCacheManifestKey(cacheId: string): string {
  return `imgcache:v1:m:${cacheId}`
}

export function localImageCacheChunkKey(cacheId: string, index: number): string {
  return `imgcache:v1:c:${cacheId}:${index}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const isCount = (value: unknown, min: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min

export function parseLocalImageCacheManifest(raw: string): LocalImageCacheManifest | null {
  const decoded = decodeDeviceStoreValue(raw)
  if (
    !isRecord(decoded) ||
    decoded.v !== 1 ||
    typeof decoded.ownerKey !== 'string' ||
    typeof decoded.mime !== 'string' ||
    !isCount(decoded.byteLength, 0) ||
    !isCount(decoded.chunkCount, 1) ||
    typeof decoded.thumbnailUri !== 'string' ||
    !isCount(decoded.createdAt, 0)
  ) {
    return null
  }
  const { ownerKey, mime, byteLength, chunkCount, thumbnailUri, createdAt } = decoded
  return { v: 1, ownerKey, mime, byteLength, chunkCount, thumbnailUri, createdAt }
}

export function parseLocalImageCacheIndex(raw: string | null): LocalImageCacheIndexEntry[] {
  const decoded = raw === null ? null : decodeDeviceStoreValue(raw)
  if (!isRecord(decoded) || decoded.v !== 1 || !Array.isArray(decoded.entries)) {
    return []
  }
  return decoded.entries.flatMap((item: unknown) =>
    isRecord(item) &&
    isValidLocalImageCacheId(item.id) &&
    isCount(item.bytes, 0) &&
    isCount(item.chunkCount, 1) &&
    isCount(item.createdAt, 0)
      ? [{ id: item.id, bytes: item.bytes, chunkCount: item.chunkCount, createdAt: item.createdAt }]
      : []
  )
}

export function encodeLocalImageCacheIndex(
  entries: readonly LocalImageCacheIndexEntry[]
): string | null {
  return entries.length === 0 ? null : encodeDeviceStoreValue({ v: 1, entries })
}

/** Strips a data-URL prefix and pads to whole groups, so every chunk but the last is a clean slice. */
export function canonicalLocalImageBase64(input: string): string | null {
  try {
    const normalized = normalizeMobileClipboardImageBase64(input)
    return normalized.length === 0
      ? null
      : normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')
  } catch {
    return null
  }
}

/** Best effort: an entry it can't delete expires with the TTL or the store's own eviction. */
export async function deleteLocalImageCacheEntry(
  store: PageDeviceStore,
  cacheId: string,
  chunkCount: number
): Promise<void> {
  const keys = [
    localImageCacheManifestKey(cacheId),
    ...Array.from({ length: chunkCount }, (_, index) => localImageCacheChunkKey(cacheId, index))
  ]
  await store
    .write(
      'cache',
      keys.map((key) => ({ key, value: null }))
    )
    .catch(() => undefined)
}
