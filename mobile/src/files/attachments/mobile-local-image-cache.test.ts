import { describe, expect, it } from 'vitest'
import { decodeDeviceStoreValue } from '../../device-store/device-store-value-codec'
import type {
  PageDeviceStore,
  PageDeviceStoreWriteOp
} from '../../mobile-web-shell/bridge/page-storage/page-device-store'
import { createLocalImageCache } from './mobile-local-image-cache'
import {
  LOCAL_IMAGE_CACHE_CHUNK_BASE64_CHARS,
  localImageCacheChunkKey,
  localImageCacheIndexKey,
  localImageCacheManifestKey,
  localImageCacheOwnerKeyFromScope,
  MAX_SINGLE_CACHED_IMAGE_BASE64_CHARS
} from './mobile-local-image-cache-format'

function fakeStore() {
  const rows = new Map<string, string>()
  const state: {
    available: boolean
    readsUnavailable: boolean
    refuseWriteAt: number | null
    refuseChunkWrites: boolean
    writes: number
  } = {
    available: true,
    readsUnavailable: false,
    // Refuses the write call with this 0-based index (counting every write call).
    refuseWriteAt: null,
    refuseChunkWrites: false,
    writes: 0
  }
  const store: PageDeviceStore = {
    available: () => state.available,
    read: async (_table, keys) =>
      state.readsUnavailable
        ? { status: 'unavailable' }
        : { status: 'ok', values: keys.map((key) => rows.get(key) ?? null) },
    write: async (_table, ops: readonly PageDeviceStoreWriteOp[]) => {
      const call = state.writes++
      if (
        call === state.refuseWriteAt ||
        (state.refuseChunkWrites && ops.some((op) => op.key.startsWith('imgcache:v1:c:')))
      ) {
        return { written: false, refusal: 'unavailable' }
      }
      for (const op of ops) {
        if (op.value === null) {
          rows.delete(op.key)
        } else {
          rows.set(op.key, op.value)
        }
      }
      return { written: true }
    }
  }
  return { rows, state, store }
}

const OWNER_A = 'chat:wt-a'
const OWNER_B = 'chat:wt-b'
const IMAGE = 'iVBORw0KGgoAAAANSUhEUg' // 22 chars: pads to 24

function setup(
  options: {
    active?: Record<string, readonly string[]>
    loaded?: readonly string[]
    clock?: { now: number }
    maxImages?: number
    maxBytes?: number
  } = {}
) {
  const fake = fakeStore()
  let seq = 0
  const clock = options.clock ?? { now: 1_000_000 }
  const cache = createLocalImageCache({
    getStore: () => fake.store,
    now: () => clock.now,
    nextId: () => `img-${++seq}`,
    getActiveCacheIds: (owner) => new Set(options.active?.[owner] ?? []),
    isOwnerLoaded: (owner) => options.loaded?.includes(owner) ?? false,
    ...(options.maxImages ? { maxImages: options.maxImages } : {}),
    ...(options.maxBytes ? { maxBytes: options.maxBytes } : {})
  })
  return { ...fake, cache, clock }
}

describe('mobile local image cache', () => {
  it('derives an owner only from three-part tab scopes', () => {
    expect(localImageCacheOwnerKeyFromScope('host\0wt\0tab')).not.toBeNull()
    expect(localImageCacheOwnerKeyFromScope('host\0wt\0tab')).toBe(
      localImageCacheOwnerKeyFromScope('host\0wt\0other-tab')
    )
    expect(localImageCacheOwnerKeyFromScope('queued-edit:123')).toBeNull()
    expect(localImageCacheOwnerKeyFromScope('host\0wt')).toBeNull()
    expect(localImageCacheOwnerKeyFromScope(null)).toBeNull()
  })

  it('round-trips a multi-chunk image and stores its chunk count in the manifest', async () => {
    const { cache, rows } = setup()
    const base64 = 'A'.repeat(LOCAL_IMAGE_CACHE_CHUNK_BASE64_CHARS * 2 + 4)
    const saved = await cache.save({
      ownerKey: OWNER_A,
      base64,
      mime: 'image/jpeg',
      thumbnailUri: 'data:image/jpeg;base64,AA=='
    })
    expect(saved).toEqual({ ok: true, cacheId: 'img-1', durable: true })
    expect(rows.has(localImageCacheChunkKey('img-1', 2))).toBe(true)
    expect(rows.has(localImageCacheChunkKey('img-1', 3))).toBe(false)
    const read = await cache.read('img-1')
    expect(read).toMatchObject({ status: 'ok', mime: 'image/jpeg', base64 })
    const manifest = await cache.readManifest('img-1')
    expect(manifest.status === 'ok' && manifest.manifest.chunkCount).toBe(3)
  })

  it('tells an image too large to cache apart from a full cache', async () => {
    const { cache } = setup({ maxImages: 1 })
    const huge = 'A'.repeat(MAX_SINGLE_CACHED_IMAGE_BASE64_CHARS + 4)
    expect(
      await cache.save({ ownerKey: OWNER_A, base64: huge, mime: 'image/png', thumbnailUri: '' })
    ).toEqual({ ok: false, reason: 'too-large' })
    await cache.save({ ownerKey: OWNER_A, base64: IMAGE, mime: 'image/png', thumbnailUri: '' })
    // The first entry is unreferenced, but the owner's drafts never loaded, so nothing may be evicted.
    expect(
      await cache.save({ ownerKey: OWNER_A, base64: IMAGE, mime: 'image/png', thumbnailUri: '' })
    ).toEqual({ ok: false, reason: 'over-budget' })
  })

  it('evicts only its own unreferenced entries, never another worktree’s (i)', async () => {
    const env = setup({
      active: { [OWNER_A]: ['img-1'] },
      loaded: [OWNER_A, OWNER_B],
      maxImages: 2
    })
    await env.cache.save({ ownerKey: OWNER_A, base64: IMAGE, mime: 'image/png', thumbnailUri: '' }) // img-1, referenced
    await env.cache.save({ ownerKey: OWNER_B, base64: IMAGE, mime: 'image/png', thumbnailUri: '' }) // img-2, B's
    await env.cache.save({ ownerKey: OWNER_A, base64: IMAGE, mime: 'image/png', thumbnailUri: '' }) // img-3, unreferenced
    expect(
      (
        await env.cache.save({
          ownerKey: OWNER_A,
          base64: IMAGE,
          mime: 'image/png',
          thumbnailUri: ''
        })
      ).ok
    ).toBe(true) // img-4 evicts img-3
    expect(env.rows.has(localImageCacheManifestKey('img-3'))).toBe(false)
    expect(env.rows.has(localImageCacheManifestKey('img-1'))).toBe(true)
    expect(env.rows.has(localImageCacheManifestKey('img-2'))).toBe(true)
  })

  it('sweeps only a loaded owner’s orphans past the grace window (i)', async () => {
    const clock = { now: 1_000_000 }
    const env = setup({ active: { [OWNER_A]: ['img-1'] }, loaded: [OWNER_A], clock })
    await env.cache.save({ ownerKey: OWNER_A, base64: IMAGE, mime: 'image/png', thumbnailUri: '' })
    await env.cache.save({ ownerKey: OWNER_A, base64: IMAGE, mime: 'image/png', thumbnailUri: '' })
    await env.cache.save({ ownerKey: OWNER_B, base64: IMAGE, mime: 'image/png', thumbnailUri: '' })
    await env.cache.sweepOwner(OWNER_A)
    expect(env.rows.has(localImageCacheManifestKey('img-2'))).toBe(true) // inside the grace window
    clock.now += 6 * 60 * 1000
    await env.cache.sweepOwner(OWNER_A)
    await env.cache.sweepOwner(OWNER_B) // not loaded: deletes nothing
    expect(env.rows.has(localImageCacheManifestKey('img-1'))).toBe(true)
    expect(env.rows.has(localImageCacheManifestKey('img-2'))).toBe(false)
    expect(env.rows.has(localImageCacheManifestKey('img-3'))).toBe(true)
  })

  it('reads a missing chunk as missing and clears what is left, but a locked store as unavailable (ii)', async () => {
    const env = setup()
    const base64 = 'A'.repeat(LOCAL_IMAGE_CACHE_CHUNK_BASE64_CHARS + 4)
    await env.cache.save({ ownerKey: OWNER_A, base64, mime: 'image/png', thumbnailUri: '' })
    env.state.readsUnavailable = true
    expect(await env.cache.read('img-1')).toEqual({ status: 'unavailable' })
    env.state.readsUnavailable = false
    expect(env.rows.has(localImageCacheManifestKey('img-1'))).toBe(true)
    env.rows.delete(localImageCacheChunkKey('img-1', 1))
    expect(await env.cache.read('img-1')).toEqual({ status: 'missing' })
    expect(env.rows.has(localImageCacheManifestKey('img-1'))).toBe(false)
    expect(env.rows.has(localImageCacheChunkKey('img-1', 0))).toBe(false)
  })

  it('reads a live image even after the host-wide eviction dropped its index (ii)', async () => {
    const env = setup()
    await env.cache.save({ ownerKey: OWNER_A, base64: IMAGE, mime: 'image/png', thumbnailUri: '' })
    env.rows.delete(localImageCacheIndexKey(OWNER_A))
    expect(await env.cache.read('img-1')).toMatchObject({ status: 'ok' })
  })

  it('serializes concurrent index writes for one owner without losing entries (iii)', async () => {
    const env = setup({
      loaded: [OWNER_A],
      active: { [OWNER_A]: ['img-1', 'img-2', 'img-3', 'img-4'] }
    })
    await Promise.all(
      [1, 2, 3, 4].map(() =>
        env.cache.save({ ownerKey: OWNER_A, base64: IMAGE, mime: 'image/png', thumbnailUri: '' })
      )
    )
    await Promise.all([
      env.cache.remove('img-2', OWNER_A, { force: true }),
      env.cache.sweepOwner(OWNER_A)
    ])
    const index = JSON.stringify(
      decodeDeviceStoreValue(env.rows.get(localImageCacheIndexKey(OWNER_A))!)
    )
    for (const id of ['img-1', 'img-3', 'img-4']) {
      expect(index).toContain(id)
    }
    expect(index).not.toContain('img-2')
  })

  it('rolls back written chunks when a write fails midway and still keeps the image in memory (C4)', async () => {
    const env = setup()
    // Call 0 is the index read (no write); writes: chunk 0 ok, chunk 1 refused.
    env.state.refuseWriteAt = 1
    const base64 = 'A'.repeat(LOCAL_IMAGE_CACHE_CHUNK_BASE64_CHARS + 4)
    const saved = await env.cache.save({
      ownerKey: OWNER_A,
      base64,
      mime: 'image/png',
      thumbnailUri: ''
    })
    expect(saved).toMatchObject({ ok: true, durable: false })
    expect([...env.rows.keys()].filter((key) => key.startsWith('imgcache:v1:c:'))).toEqual([])
    expect(saved.ok && (await env.cache.read(saved.cacheId))).toMatchObject({
      status: 'ok',
      base64
    })
  })

  it('keeps an image in memory when the store refuses every write (C4)', async () => {
    const env = setup()
    env.state.refuseChunkWrites = true
    const saved = await env.cache.save({
      ownerKey: OWNER_A,
      base64: IMAGE,
      mime: 'image/png',
      thumbnailUri: ''
    })
    expect(saved).toMatchObject({ ok: true, durable: false })
  })

  it('never deletes an image a draft still references unless forced', async () => {
    const env = setup({ active: { [OWNER_A]: ['img-1'] } })
    await env.cache.save({ ownerKey: OWNER_A, base64: IMAGE, mime: 'image/png', thumbnailUri: '' })
    await env.cache.remove('img-1', OWNER_A)
    expect(env.rows.has(localImageCacheManifestKey('img-1'))).toBe(true)
    await env.cache.remove('img-1', OWNER_A, { force: true })
    expect(env.rows.has(localImageCacheManifestKey('img-1'))).toBe(false)
  })
})
