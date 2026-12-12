import { createNonSecureContextUuid as createUuidV4 } from '../../../../src/shared/identifiers/non-secure-context-uuid'
import { base64DecodedByteLength } from '../../../../src/shared/agent-session/agent-session-attachments'
import {
  readPageDeviceStore,
  type PageDeviceStore
} from '../../mobile-web-shell/bridge/page-storage/page-device-store'
import {
  canonicalLocalImageBase64,
  deleteLocalImageCacheEntry,
  isValidLocalImageCacheId,
  LOCAL_IMAGE_CACHE_CHUNK_BASE64_CHARS,
  LOCAL_IMAGE_CACHE_MAX_BYTES,
  LOCAL_IMAGE_CACHE_MAX_IMAGES,
  LOCAL_IMAGE_CACHE_SWEEP_GRACE_MS,
  LOCAL_IMAGE_CACHE_TTL_MS,
  localImageCacheChunkKey,
  localImageCacheManifestKey,
  MAX_SINGLE_CACHED_IMAGE_BASE64_CHARS,
  parseLocalImageCacheManifest,
  type LocalImageCacheHostHooks,
  type LocalImageCacheManifest,
  type LocalImageCacheManifestReadResult,
  type LocalImageCacheReadResult,
  type LocalImageCacheSaveInput,
  type LocalImageCacheSaveResult
} from './mobile-local-image-cache-format'
import {
  readLocalImageCacheIndex,
  writeDurableLocalImage,
  writeLocalImageCacheIndex
} from './mobile-local-image-cache-write'

export { localImageCacheOwnerKeyFromScope } from './mobile-local-image-cache-format'

// Pictures a chat composer picked, kept on the phone until the host has them, so a dropped
// connection or a reload never loses one. Shells without the device store keep them in memory.

const READ_BATCH_CHUNKS = 4
const MEMORY_MAX_IMAGES = 20
const MEMORY_MAX_BYTES = 24 * 1024 * 1024

type MemoryEntry = { readonly manifest: LocalImageCacheManifest; readonly base64: string }

export type LocalImageCacheOptions = {
  readonly getStore?: () => PageDeviceStore | null
  readonly now?: () => number
  readonly nextId?: () => string
  readonly getActiveCacheIds?: LocalImageCacheHostHooks['getActiveCacheIds']
  readonly isOwnerLoaded?: LocalImageCacheHostHooks['isOwnerLoaded']
  readonly maxImages?: number
  readonly maxBytes?: number
}

export function createLocalImageCache(options: LocalImageCacheOptions = {}) {
  const getStore = (): PageDeviceStore | null => {
    const store = (options.getStore ?? readPageDeviceStore)()
    return store?.available() ? store : null
  }
  const now = options.now ?? Date.now
  const nextId = options.nextId ?? createUuidV4
  const budget = {
    maxImages: options.maxImages ?? LOCAL_IMAGE_CACHE_MAX_IMAGES,
    maxBytes: options.maxBytes ?? LOCAL_IMAGE_CACHE_MAX_BYTES,
    ttlMs: LOCAL_IMAGE_CACHE_TTL_MS
  }
  let hooks: LocalImageCacheHostHooks = {
    getActiveCacheIds: options.getActiveCacheIds ?? (() => new Set()),
    isOwnerLoaded: options.isOwnerLoaded ?? (() => false)
  }
  const memory = new Map<string, MemoryEntry>()
  // Every index read-modify-write for one owner runs in turn, so overlapping picks, removes and
  // sweeps never write over each other's entries.
  const ownerTails = new Map<string, Promise<unknown>>()

  function underOwnerLock<T>(ownerKey: string, task: () => Promise<T>): Promise<T> {
    const run = (ownerTails.get(ownerKey) ?? Promise.resolve()).then(task)
    const settled = run.catch(() => undefined)
    ownerTails.set(ownerKey, settled)
    void settled.then(() => {
      if (ownerTails.get(ownerKey) === settled) {
        ownerTails.delete(ownerKey)
      }
    })
    return run
  }

  function saveToMemory(
    manifest: LocalImageCacheManifest,
    base64: string
  ): LocalImageCacheSaveResult {
    const bytes = (): number =>
      [...memory.values()].reduce((sum, entry) => sum + entry.manifest.byteLength, 0)
    const fits = (): boolean =>
      memory.size < MEMORY_MAX_IMAGES && bytes() + manifest.byteLength <= MEMORY_MAX_BYTES
    // Map order is insertion order: the oldest unreferenced copies go first.
    for (const [id, entry] of memory) {
      if (fits()) {
        break
      }
      if (!hooks.getActiveCacheIds(entry.manifest.ownerKey).has(id)) {
        memory.delete(id)
      }
    }
    if (!fits()) {
      return { ok: false, reason: 'over-budget' }
    }
    const cacheId = nextId()
    memory.set(cacheId, { manifest, base64 })
    return { ok: true, cacheId, durable: false }
  }

  async function save(input: LocalImageCacheSaveInput): Promise<LocalImageCacheSaveResult> {
    const base64 = canonicalLocalImageBase64(input.base64)
    if (base64 === null) {
      return { ok: false, reason: 'invalid' }
    }
    if (base64.length > MAX_SINGLE_CACHED_IMAGE_BASE64_CHARS) {
      return { ok: false, reason: 'too-large' }
    }
    const manifest: LocalImageCacheManifest = {
      v: 1,
      ownerKey: input.ownerKey,
      mime: input.mime,
      byteLength: base64DecodedByteLength(base64),
      chunkCount: Math.max(1, Math.ceil(base64.length / LOCAL_IMAGE_CACHE_CHUNK_BASE64_CHARS)),
      thumbnailUri: input.thumbnailUri,
      createdAt: now()
    }
    const store = getStore()
    if (!store) {
      return saveToMemory(manifest, base64)
    }
    const cacheId = nextId()
    const outcome = await underOwnerLock(input.ownerKey, () =>
      writeDurableLocalImage(
        store,
        { cacheId, base64, manifest },
        {
          budget,
          readActiveIds: () => hooks.getActiveCacheIds(input.ownerKey),
          ownerLoaded: hooks.isOwnerLoaded(input.ownerKey),
          now: manifest.createdAt
        }
      )
    )
    if (outcome === 'written') {
      return { ok: true, cacheId, durable: true }
    }
    // A refused write must not lose a picked photo: it still uploads, and lives for this page.
    return outcome === 'over-budget'
      ? { ok: false, reason: 'over-budget' }
      : saveToMemory(manifest, base64)
  }

  async function dropFromIndex(store: PageDeviceStore, ownerKey: string, cacheId: string) {
    await underOwnerLock(ownerKey, async () => {
      const entries = await readLocalImageCacheIndex(store, ownerKey)
      if (entries?.some((entry) => entry.id === cacheId)) {
        await writeLocalImageCacheIndex(
          store,
          ownerKey,
          entries.filter((entry) => entry.id !== cacheId)
        )
      }
    })
  }

  // Reads the manifest directly, never through the index: the store's own eviction may drop an
  // index while the image it lists is still whole.
  async function readManifest(cacheId: string): Promise<LocalImageCacheManifestReadResult> {
    const inMemory = memory.get(cacheId)
    if (inMemory) {
      return { status: 'ok', manifest: inMemory.manifest }
    }
    const store = getStore()
    if (!isValidLocalImageCacheId(cacheId) || !store) {
      return { status: 'missing' }
    }
    const read = await store.read('cache', [localImageCacheManifestKey(cacheId)])
    if (read.status !== 'ok') {
      return { status: 'unavailable' }
    }
    const raw = read.values[0] ?? null
    const manifest = raw === null ? null : parseLocalImageCacheManifest(raw)
    return manifest ? { status: 'ok', manifest } : { status: 'missing' }
  }

  /** `missing` only when the store answered and a piece is gone; a locked store reads `unavailable`. */
  async function read(cacheId: string): Promise<LocalImageCacheReadResult> {
    const inMemory = memory.get(cacheId)
    if (inMemory) {
      const { mime, thumbnailUri } = inMemory.manifest
      return { status: 'ok', mime, thumbnailUri, base64: inMemory.base64 }
    }
    const manifestRead = await readManifest(cacheId)
    const store = getStore()
    if (manifestRead.status !== 'ok' || !store) {
      return manifestRead.status === 'ok' ? { status: 'unavailable' } : manifestRead
    }
    const { manifest } = manifestRead
    const parts: string[] = []
    for (let start = 0; start < manifest.chunkCount; start += READ_BATCH_CHUNKS) {
      const keys = Array.from(
        { length: Math.min(READ_BATCH_CHUNKS, manifest.chunkCount - start) },
        (_, offset) => localImageCacheChunkKey(cacheId, start + offset)
      )
      const batch = await store.read('cache', keys)
      if (batch.status !== 'ok') {
        return { status: 'unavailable' }
      }
      for (const value of batch.values) {
        if (value === null) {
          await deleteLocalImageCacheEntry(store, cacheId, manifest.chunkCount)
          await dropFromIndex(store, manifest.ownerKey, cacheId)
          return { status: 'missing' }
        }
        parts.push(value)
      }
    }
    return {
      status: 'ok',
      mime: manifest.mime,
      thumbnailUri: manifest.thumbnailUri,
      base64: parts.join('')
    }
  }

  /** Deletes a copy nothing holds any more; one a draft or queued send still references stays. */
  async function remove(
    cacheId: string,
    ownerKey: string | null | undefined,
    options?: { readonly force?: boolean }
  ): Promise<void> {
    const owner = ownerKey ?? memory.get(cacheId)?.manifest.ownerKey
    const referenced = () =>
      !options?.force && !!owner && hooks.getActiveCacheIds(owner).has(cacheId)
    if (referenced() || memory.delete(cacheId)) {
      return
    }
    const store = getStore()
    if (!store || !owner || !isValidLocalImageCacheId(cacheId)) {
      return
    }
    await underOwnerLock(owner, async () => {
      if (referenced()) {
        return
      }
      const entries = (await readLocalImageCacheIndex(store, owner)) ?? []
      const manifest = await readManifest(cacheId)
      const chunkCount =
        manifest.status === 'ok'
          ? manifest.manifest.chunkCount
          : (entries.find((entry) => entry.id === cacheId)?.chunkCount ?? 0)
      await deleteLocalImageCacheEntry(store, cacheId, chunkCount)
      if (entries.some((entry) => entry.id === cacheId)) {
        await writeLocalImageCacheIndex(
          store,
          owner,
          entries.filter((entry) => entry.id !== cacheId)
        )
      }
    })
  }

  /** Clears an owner's expired copies and orphans; only once its saved drafts are in, so none is live. */
  async function sweepOwner(ownerKey: string): Promise<void> {
    const store = getStore()
    if (!store || !hooks.isOwnerLoaded(ownerKey)) {
      return
    }
    await underOwnerLock(ownerKey, async () => {
      const entries = await readLocalImageCacheIndex(store, ownerKey)
      const active = hooks.getActiveCacheIds(ownerKey)
      const at = now()
      const stale = (entries ?? []).filter(
        (entry) =>
          at - entry.createdAt > budget.ttlMs ||
          (!active.has(entry.id) && at - entry.createdAt > LOCAL_IMAGE_CACHE_SWEEP_GRACE_MS)
      )
      if (!entries || stale.length === 0) {
        return
      }
      for (const entry of stale) {
        await deleteLocalImageCacheEntry(store, entry.id, entry.chunkCount)
      }
      await writeLocalImageCacheIndex(
        store,
        ownerKey,
        entries.filter((entry) => !stale.includes(entry))
      )
    })
  }

  return {
    setHostHooks(next: LocalImageCacheHostHooks): void {
      hooks = next
    },
    save,
    readManifest,
    read,
    remove,
    sweepOwner
  }
}

export const mobileLocalImageCache = createLocalImageCache()
