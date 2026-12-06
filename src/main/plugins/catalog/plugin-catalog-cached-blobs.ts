import { createHash } from 'node:crypto'
import type { PluginImageCache } from '../media/plugin-image-cache'
import type { CatalogFile, ListedBlob } from './plugin-catalog-fetch-round'

const CACHE_READ_BATCH_SIZE = 16

/** Git's blob object ID: SHA-1 of `blob <size>\0<bytes>`. */
export function gitBlobSha1(bytes: Uint8Array): string {
  return createHash('sha1').update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex')
}

/**
 * Satisfies requested catalog blobs from the verified local image cache when their bytes match
 * both the catalog's SHA-256 and the commit tree's Git blob SHA-1 at that path.
 */
export async function reuseCachedCatalogBlobs(input: {
  pending: ReadonlyMap<string, number>
  objects: ReadonlyMap<string, string | null>
  local: Set<string>
  files: Map<string, CatalogFile>
  listed: Map<string, ListedBlob>
  expectedHashes: ReadonlyMap<string, string>
  imageCache: PluginImageCache
  reusedImages?: Set<Buffer>
  maxRetainedBytes: number
  maxRoundBytes: number
}): Promise<{ remaining: Map<string, number>; reusedBytes: number }> {
  const { pending, objects, local, files, listed, expectedHashes, imageCache, reusedImages } = input
  let retainedBytes = 0
  for (const file of files.values()) {
    retainedBytes += file?.bytes?.byteLength ?? 0
  }
  let reusedBytes = 0
  const remaining = new Map<string, number>()
  // Why by hash: a catalog can list one image under many paths; each alias shares one cache read,
  // one buffer and one SHA-1 instead of holding a copy per path.
  const cachedByHash = new Map<string, Promise<{ bytes: Buffer; object: string } | null>>()
  const readCached = (sha256: string): Promise<{ bytes: Buffer; object: string } | null> => {
    let cached = cachedByHash.get(sha256)
    if (!cached) {
      cached = imageCache
        .get(sha256)
        .then((hit) => (hit ? { bytes: hit.bytes, object: gitBlobSha1(hit.bytes) } : null))
      cachedByHash.set(sha256, cached)
    }
    return cached
  }
  const entries = [...pending]
  for (let index = 0; index < entries.length; index += CACHE_READ_BATCH_SIZE) {
    const batch = entries.slice(index, index + CACHE_READ_BATCH_SIZE)
    const lookups = await Promise.all(
      batch.map(async ([path, maxBytes]) => {
        const object = objects.get(path)
        const sha256 = object && !local.has(path) ? expectedHashes.get(path) : undefined
        if (!object || !sha256 || retainedBytes >= input.maxRetainedBytes) {
          return { path, maxBytes, object, cached: null }
        }
        return { path, maxBytes, object, cached: await readCached(sha256) }
      })
    )
    let hitRoundCap = false
    for (const { path, maxBytes, object, cached } of lookups) {
      if (
        object &&
        cached &&
        cached.bytes.byteLength <= maxBytes &&
        retainedBytes + cached.bytes.byteLength <= input.maxRetainedBytes &&
        cached.object === object
      ) {
        files.set(path, { size: cached.bytes.byteLength, bytes: cached.bytes })
        listed.set(path, { object, size: cached.bytes.byteLength })
        local.add(path)
        reusedImages?.add(cached.bytes)
        retainedBytes += cached.bytes.byteLength
        reusedBytes += cached.bytes.byteLength
        if (reusedBytes >= input.maxRoundBytes) {
          hitRoundCap = true
          break
        }
        continue
      }
      remaining.set(path, maxBytes)
    }
    if (hitRoundCap) {
      break
    }
  }
  return { remaining, reusedBytes }
}
