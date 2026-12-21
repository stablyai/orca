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
  missedImageHashes?: Set<string>
  reusedImages?: Set<Buffer>
  maxRetainedBytes: number
  maxRoundBytes: number
}): Promise<{ remaining: Map<string, number>; reusedBytes: number }> {
  const { pending, objects, local, files, listed, expectedHashes, imageCache, reusedImages } = input
  let retainedBytes = 0
  for (const file of files.values()) {
    retainedBytes += file?.released ? file.size : (file?.bytes?.byteLength ?? 0)
  }
  let reusedBytes = 0
  const remaining = new Map<string, number>()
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
        return {
          path,
          maxBytes,
          object,
          cached: await imageCache.get(sha256, input.missedImageHashes)
        }
      })
    )
    let hitRoundCap = false
    for (const { path, maxBytes, object, cached } of lookups) {
      if (
        object &&
        cached &&
        cached.bytes.byteLength <= maxBytes &&
        retainedBytes + cached.bytes.byteLength <= input.maxRetainedBytes &&
        gitBlobSha1(cached.bytes) === object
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
