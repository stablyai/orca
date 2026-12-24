import {
  readProtectedUsageCacheJson,
  protectedUsageCacheJson
} from '../usage/cache/usage-cache-protected-json'
import {
  decodedUsageCacheText,
  MAX_GZIP_PLAIN_BYTES,
  MIN_GZIP_PLAIN_BYTES,
  publishGzipUsageCache
} from '../usage/cache/usage-cache-gzip'
import {
  writeUsageSourceCacheData,
  type UsageSourceCacheRef
} from '../usage/cache/usage-source-cache-file'

// Match the shared gzip path's plain-size bound, which the generic usage-source cache already uses.
export const MAX_COMPRESSED_BYTES = MAX_GZIP_PLAIN_BYTES

// Smaller histories can use more peak memory when an append triggers a rewrite.
const MIN_BATCHED_SOURCE_BYTES = 24 * 1024 * 1024

export function isClaudeUsageCacheCompressible(plainBytes: number): boolean {
  return plainBytes >= MIN_GZIP_PLAIN_BYTES && plainBytes <= MAX_COMPRESSED_BYTES
}

export async function readClaudeUsageJson<T extends { usageIntegrity?: unknown }>(
  input: string | UsageSourceCacheRef,
  domain: string,
  strict = true
): Promise<{ parsed: T; verified: boolean }> {
  if (typeof input === 'string' || input.schemaVersion !== 7) {
    const path = typeof input === 'string' ? input : input.path
    return readProtectedUsageCacheJson<T>(decodedUsageCacheText(path), domain, strict)
  }
  let large = false
  const chunks = decodedUsageCacheText(input.path, undefined, (bytes) => {
    large = bytes >= MIN_BATCHED_SOURCE_BYTES
  })
  return readProtectedUsageCacheJson<T>(chunks, domain, strict, {
    ref: input,
    enabled: () => large
  })
}

export async function writeClaudeUsageJson(
  ref: UsageSourceCacheRef,
  value: unknown,
  domain: string,
  sealed: boolean
): Promise<void> {
  const material = protectedUsageCacheJson(value, domain, sealed)
  const compressible = isClaudeUsageCacheCompressible(material.bytes)
  if (
    !compressible ||
    !(await publishGzipUsageCache(ref.path, material.encode(), MAX_COMPRESSED_BYTES))
  ) {
    await writeUsageSourceCacheData(ref, material.encode())
  }
}
