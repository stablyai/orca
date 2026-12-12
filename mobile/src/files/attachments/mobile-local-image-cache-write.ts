import { encodeDeviceStoreValue } from '../../device-store/device-store-value-codec'
import type { PageDeviceStore } from '../../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  deleteLocalImageCacheEntry,
  encodeLocalImageCacheIndex,
  LOCAL_IMAGE_CACHE_CHUNK_BASE64_CHARS,
  localImageCacheChunkKey,
  localImageCacheIndexKey,
  localImageCacheManifestKey,
  parseLocalImageCacheIndex,
  type LocalImageCacheIndexEntry,
  type LocalImageCacheManifest
} from './mobile-local-image-cache-format'

export type LocalImageCacheBudget = {
  readonly maxImages: number
  readonly maxBytes: number
  readonly ttlMs: number
}

export async function readLocalImageCacheIndex(
  store: PageDeviceStore,
  ownerKey: string
): Promise<LocalImageCacheIndexEntry[] | null> {
  const read = await store.read('cache', [localImageCacheIndexKey(ownerKey)])
  return read.status === 'ok' ? parseLocalImageCacheIndex(read.values[0] ?? null) : null
}

export async function writeLocalImageCacheIndex(
  store: PageDeviceStore,
  ownerKey: string,
  entries: readonly LocalImageCacheIndexEntry[]
): Promise<boolean> {
  const key = localImageCacheIndexKey(ownerKey)
  return (await store.write('cache', [{ key, value: encodeLocalImageCacheIndex(entries) }])).written
}

const bytesOf = (entries: readonly LocalImageCacheIndexEntry[]): number =>
  entries.reduce((sum, entry) => sum + entry.bytes, 0)

/**
 * Writes one image under its owner's index; the caller holds the owner's lock. Expired entries go
 * first; with the owner's drafts loaded, the oldest unreferenced ones go until the new image fits.
 * Chunks go one per write so no call nears the bridge frame; any refusal rolls back what was written.
 */
export async function writeDurableLocalImage(
  store: PageDeviceStore,
  image: {
    readonly cacheId: string
    readonly base64: string
    readonly manifest: LocalImageCacheManifest
  },
  context: {
    readonly budget: LocalImageCacheBudget
    /** Read once the index is in, so a chip referenced while it loaded is never evicted. */
    readonly readActiveIds: () => ReadonlySet<string>
    readonly ownerLoaded: boolean
    readonly now: number
  }
): Promise<'written' | 'over-budget' | 'unavailable'> {
  const { cacheId, base64, manifest } = image
  const { budget, readActiveIds, ownerLoaded, now } = context
  const entries = await readLocalImageCacheIndex(store, manifest.ownerKey)
  if (entries === null) {
    return 'unavailable'
  }
  const fits = (list: readonly LocalImageCacheIndexEntry[]): boolean =>
    list.length + 1 <= budget.maxImages && bytesOf(list) + manifest.byteLength <= budget.maxBytes
  let kept = entries.filter((entry) => now - entry.createdAt <= budget.ttlMs)
  if (ownerLoaded) {
    const active = readActiveIds()
    const evictable = kept
      .filter((entry) => !active.has(entry.id))
      .sort((a, b) => a.createdAt - b.createdAt)
    for (const entry of evictable) {
      if (fits(kept)) {
        break
      }
      kept = kept.filter((candidate) => candidate !== entry)
    }
  }
  const evicted = entries.filter((entry) => !kept.includes(entry))
  for (const entry of evicted) {
    await deleteLocalImageCacheEntry(store, entry.id, entry.chunkCount)
  }
  const keepIndex = async (): Promise<void> => {
    if (evicted.length > 0) {
      await writeLocalImageCacheIndex(store, manifest.ownerKey, kept)
    }
  }
  if (!fits(kept)) {
    await keepIndex()
    return 'over-budget'
  }
  for (let index = 0; index < manifest.chunkCount; index += 1) {
    const start = index * LOCAL_IMAGE_CACHE_CHUNK_BASE64_CHARS
    const value = base64.slice(start, start + LOCAL_IMAGE_CACHE_CHUNK_BASE64_CHARS)
    const key = localImageCacheChunkKey(cacheId, index)
    if (!(await store.write('cache', [{ key, value }])).written) {
      await deleteLocalImageCacheEntry(store, cacheId, index)
      await keepIndex()
      return 'unavailable'
    }
  }
  const key = localImageCacheManifestKey(cacheId)
  const entry = {
    id: cacheId,
    bytes: manifest.byteLength,
    chunkCount: manifest.chunkCount,
    createdAt: now
  }
  if (
    !(await store.write('cache', [{ key, value: encodeDeviceStoreValue(manifest) }])).written ||
    !(await writeLocalImageCacheIndex(store, manifest.ownerKey, [...kept, entry]))
  ) {
    await deleteLocalImageCacheEntry(store, cacheId, manifest.chunkCount)
    await keepIndex()
    return 'unavailable'
  }
  return 'written'
}
