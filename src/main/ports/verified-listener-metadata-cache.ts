import { createHash } from 'node:crypto'
import { isValidListenerIdentity } from './workspace-port-listener-verify'

const MAX_VERIFIED_LISTENERS = 200
const VERIFIED_LISTENER_TTL_MS = 5 * 60_000

type CachedVerifiedListener = {
  digest: string
  expiresAt: number
}

// Cache verified (origin, pid, socketId) -> sha256([title, faviconDataUrl]) so unchanged refreshes skip lsof / /proc checks.
const verifiedListenerMetadata = new Map<string, CachedVerifiedListener>()
let invalidationGeneration = 0

export function verifiedListenerCacheKey(
  origin: string,
  pid: number | undefined,
  socketId: string | undefined
): string | null {
  return isValidListenerIdentity(pid, socketId) ? `${origin}\0${pid}\0${socketId}` : null
}

export function verifiedListenerCacheGeneration(): number {
  return invalidationGeneration
}

export function listenerMetadataDigest(
  title: string | null,
  faviconDataUrl: string | null
): string {
  return createHash('sha256')
    .update(JSON.stringify([title, faviconDataUrl]))
    .digest('hex')
}

export function hasVerifiedListenerDigest(cacheKey: string, digest: string): boolean {
  const entry = verifiedListenerMetadata.get(cacheKey)
  if (!entry) {
    return false
  }
  if (entry.expiresAt <= Date.now()) {
    verifiedListenerMetadata.delete(cacheKey)
    return false
  }
  if (entry.digest !== digest) {
    return false
  }
  verifiedListenerMetadata.delete(cacheKey)
  verifiedListenerMetadata.set(cacheKey, entry)
  return true
}

export function setVerifiedListenerDigest(
  cacheKey: string,
  digest: string,
  generation: number
): void {
  // Never resurrect a cache entry if an invalidation raced with an in-flight verification.
  if (generation !== invalidationGeneration) {
    return
  }
  verifiedListenerMetadata.delete(cacheKey)
  verifiedListenerMetadata.set(cacheKey, {
    digest,
    expiresAt: Date.now() + VERIFIED_LISTENER_TTL_MS
  })
  if (verifiedListenerMetadata.size > MAX_VERIFIED_LISTENERS) {
    const oldest = verifiedListenerMetadata.keys().next().value
    if (oldest !== undefined) {
      verifiedListenerMetadata.delete(oldest)
    }
  }
}

export function deleteVerifiedListenerDigest(cacheKey: string): void {
  invalidationGeneration += 1
  verifiedListenerMetadata.delete(cacheKey)
}

export function invalidateMismatchedVerifiedListenerDigest(
  cacheKey: string,
  title: string | null,
  faviconDataUrl: string | null
): void {
  const entry = verifiedListenerMetadata.get(cacheKey)
  if (entry !== undefined && entry.digest !== listenerMetadataDigest(title, faviconDataUrl)) {
    invalidationGeneration += 1
    verifiedListenerMetadata.delete(cacheKey)
  }
}
