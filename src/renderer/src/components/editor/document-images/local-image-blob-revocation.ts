import { notifyLocalImageCacheKeysListeners } from './local-image-cache-key-listeners'

export const BLOB_URL_REVOCATION_GRACE_MS = 30_000

type InvalidatedImage = { key: string; bytes: number }

type ImageHold = {
  count: number
  viewers: number
  expired: boolean
  fingerprint?: { type: string; hashes: Uint8Array[] }
  invalidated?: InvalidatedImage
}

const candidates = new Map<string, Set<string>>()

function forgetCandidate(key: string, url: string): void {
  const urls = candidates.get(key)
  if (urls?.delete(url) && !urls.size) {
    candidates.delete(key)
  }
}

const heldUrls = new Map<string, ImageHold>()
const pendingBlobUrlRevocations = new Map<string, InvalidatedImage & { revokeAt: number }>()
let pendingBlobUrlRevocationTimer: ReturnType<typeof setTimeout> | null = null

export function monotonicNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

/** A viewer can keep its last decoded frame after a refocus has invalidated the cache key. */
export function holdLocalImageUrl(url: string, owner: 'viewer' | 'tile' = 'viewer'): () => void {
  const hold: ImageHold = heldUrls.get(url) ?? { count: 0, viewers: 0, expired: false }
  hold.count += 1
  hold.viewers += owner === 'viewer' ? 1 : 0
  heldUrls.set(url, hold)
  return () => {
    hold.count -= 1
    hold.viewers -= owner === 'viewer' ? 1 : 0
    if (!hold.viewers && hold.invalidated) {
      forgetCandidate(hold.invalidated.key, url)
      delete hold.invalidated
    }
    if (hold.count === 0 && heldUrls.get(url) === hold) {
      heldUrls.delete(url)
      if (hold.expired) {
        URL.revokeObjectURL(url)
      }
    }
  }
}

export function retireLocalImageUrl(url: string, invalidated?: InvalidatedImage): void {
  const hold = heldUrls.get(url)
  if (hold) {
    hold.expired = true
    // Only a decoded viewer can extend reuse past the grace period.
    if (hold.viewers && invalidated) {
      hold.invalidated = invalidated
    }
  } else {
    URL.revokeObjectURL(url)
  }
  if (invalidated && !hold?.viewers) {
    forgetCandidate(invalidated.key, url)
  }
}

export function clearLocalImageUrlHolds(): void {
  for (const [url, hold] of heldUrls) {
    if (hold.expired) {
      URL.revokeObjectURL(url)
    }
  }
  heldUrls.clear()
  candidates.clear()
}

function revokePendingBlobUrls(forceAll = false): void {
  pendingBlobUrlRevocationTimer = null
  const now = monotonicNow()
  let nextRevokeAt = Number.POSITIVE_INFINITY
  const revokedKeys: string[] = []
  for (const [url, entry] of pendingBlobUrlRevocations) {
    if (forceAll || entry.revokeAt <= now) {
      pendingBlobUrlRevocations.delete(url)
      retireLocalImageUrl(url, entry)
      revokedKeys.push(entry.key)
    } else if (entry.revokeAt < nextRevokeAt) {
      nextRevokeAt = entry.revokeAt
    }
  }
  if (!forceAll && nextRevokeAt < Number.POSITIVE_INFINITY) {
    pendingBlobUrlRevocationTimer = setTimeout(
      () => revokePendingBlobUrls(false),
      Math.max(1, nextRevokeAt - now)
    )
  }
  if (!forceAll && revokedKeys.length > 0) {
    notifyLocalImageCacheKeysListeners(revokedKeys)
  }
}

export function scheduleBlobUrlRevocation(entries: [string, string, number][]): void {
  const revokeAt = monotonicNow() + BLOB_URL_REVOCATION_GRACE_MS
  for (const [key, url, bytes] of entries) {
    let urls = candidates.get(key)
    if (!urls) {
      urls = new Set()
      candidates.set(key, urls)
    }
    urls.add(url)
    pendingBlobUrlRevocations.set(url, { key, bytes, revokeAt })
  }
  if (pendingBlobUrlRevocationTimer !== null || pendingBlobUrlRevocations.size === 0) {
    return
  }
  pendingBlobUrlRevocationTimer = setTimeout(
    () => revokePendingBlobUrls(false),
    BLOB_URL_REVOCATION_GRACE_MS
  )
}

// Bound transient memory even for large originals. Cache only digests while a viewer holds the URL.
async function matchesOriginal(
  url: string,
  hold: ImageHold | undefined,
  blob: Blob,
  superseded: () => boolean
): Promise<boolean> {
  const cached = hold?.fingerprint
  const original = cached ? null : await (await fetch(url)).blob()
  if ((original && original.size !== blob.size) || (cached?.type ?? original?.type) !== blob.type) {
    return false
  }
  // For small images a direct comparison avoids two asynchronous digest jobs.
  const useDigest = blob.size >= 64 * 1024 && crypto.subtle
  const chunk = useDigest ? 4 * 1024 * 1024 : 512 * 1024
  const hashes: Uint8Array[] = []
  for (let offset = 0; offset < blob.size; offset += chunk) {
    if (superseded()) {
      return false
    }
    const digest = async (source: Blob): Promise<Uint8Array> => {
      const bytes = await source.slice(offset, offset + chunk).arrayBuffer()
      return new Uint8Array(useDigest ? await crypto.subtle.digest('SHA-256', bytes) : bytes)
    }
    const [left, right] = await Promise.all([
      original ? digest(original) : cached?.hashes[offset / chunk],
      digest(blob)
    ])
    if (!left || left.length !== right.length) {
      return false
    }
    for (let i = 0; i < left.length; i++) {
      if (left[i] !== right[i]) {
        return false
      }
    }
    if (useDigest && !cached) {
      hashes.push(left)
    }
  }
  if (hold && hashes.length) {
    hold.fingerprint = { type: blob.type, hashes }
  }
  return true
}

export async function findMatchingLocalImageUrl(
  key: string,
  blob: Blob,
  superseded: () => boolean,
  cached?: InvalidatedImage & { url: string }
): Promise<string | undefined> {
  const urls = [...(cached ? [cached.url] : []), ...(candidates.get(key) ?? [])]
  for (const url of urls) {
    const hold = heldUrls.get(url)
    const isCached = url === cached?.url
    const original = isCached ? cached : (hold?.invalidated ?? pendingBlobUrlRevocations.get(url))
    // A tile alone can't attest to a retired URL's successful full decode.
    if ((!isCached && !hold?.viewers) || original?.key !== key || original.bytes !== blob.size) {
      continue
    }
    if (superseded()) {
      break
    }
    if (await matchesOriginal(url, hold, blob, superseded).catch(() => false)) {
      return url
    }
  }
  return undefined
}

export function reclaimLocalImageUrl(key: string, url: string): boolean {
  const hold = heldUrls.get(url)
  if (!hold?.viewers || (hold.invalidated ?? pendingBlobUrlRevocations.get(url))?.key !== key) {
    return false
  }
  forgetCandidate(key, url)
  hold.expired = false
  delete hold.invalidated
  pendingBlobUrlRevocations.delete(url)
  return true
}

/** True while an invalidated blob URL is still inside its revocation grace window and safe to display. */
export function isPendingLocalImageRevocation(url: string, key: string): boolean {
  return pendingBlobUrlRevocations.get(url)?.key === key
}

export function revokeAllPendingBlobUrls(): void {
  if (pendingBlobUrlRevocationTimer !== null) {
    clearTimeout(pendingBlobUrlRevocationTimer)
    pendingBlobUrlRevocationTimer = null
  }
  revokePendingBlobUrls(true)
  pendingBlobUrlRevocations.clear()
}
