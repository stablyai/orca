import {
  readProtectedUsageCacheJson,
  protectedUsageCacheJson
} from '../usage/cache/usage-cache-protected-json'
import {
  decodedUsageCacheText,
  MIN_GZIP_PLAIN_BYTES,
  publishGzipUsageCache
} from '../usage/cache/usage-cache-gzip'
import {
  writeUsageSourceCacheData,
  type UsageSourceCacheRef
} from '../usage/cache/usage-source-cache-file'

// Builds before the shared gzip reader reject larger expansions, so keep their limit for downgrades.
const MAX_COMPRESSED_BYTES = 128 * 1024 * 1024

// Smaller histories can use more peak memory when an append triggers a rewrite.
const MIN_BATCHED_SOURCE_BYTES = 24 * 1024 * 1024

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
  const compressible =
    material.bytes >= MIN_GZIP_PLAIN_BYTES && material.bytes <= MAX_COMPRESSED_BYTES
  if (
    !compressible ||
    !(await publishGzipUsageCache(ref.path, material.encode(), MAX_COMPRESSED_BYTES))
  ) {
    await writeUsageSourceCacheData(ref, material.encode())
  }
}
