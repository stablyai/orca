import { notifyLocalImageCacheKeysListeners } from './local-image-cache-key-listeners'

export const BLOB_URL_REVOCATION_GRACE_MS = 30_000

type InvalidatedImage = { key: string; bytes: number }

type ImageHold = {
  count: number
  viewers: number
  expired: boolean
  invalidated?: InvalidatedImage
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
    if (!hold.viewers) {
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
}

export function clearLocalImageUrlHolds(): void {
  for (const [url, hold] of heldUrls) {
    if (hold.expired) {
      URL.revokeObjectURL(url)
    }
  }
  heldUrls.clear()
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

// Compare only live originals, in bounded slices so large images never need two full ArrayBuffers.
async function matchesOriginal(
  url: string,
  blob: Blob,
  superseded: () => boolean
): Promise<boolean> {
  const response = await fetch(url)
  const original = await response.blob()
  if (original.size !== blob.size || original.type !== blob.type) {
    return false
  }
  const chunk = 512 * 1024
  for (let offset = 0; offset < blob.size; offset += chunk) {
    if (superseded()) {
      return false
    }
    const [a, b] = await Promise.all([
      original.slice(offset, offset + chunk).arrayBuffer(),
      blob.slice(offset, offset + chunk).arrayBuffer()
    ])
    const left = new Uint8Array(a)
    const right = new Uint8Array(b)
    for (let i = 0; i < left.length; i++) {
      if (left[i] !== right[i]) {
        return false
      }
    }
  }
  return true
}

export async function findMatchingLocalImageUrl(
  key: string,
  blob: Blob,
  superseded: () => boolean
): Promise<string | undefined> {
  for (const [url, hold] of heldUrls) {
    // A tile alone can't attest to a successful full decode.
    const original = hold.invalidated ?? pendingBlobUrlRevocations.get(url)
    if (!hold.viewers || original?.key !== key || original.bytes !== blob.size) {
      continue
    }
    if (superseded()) {
      break
    }
    if (await matchesOriginal(url, blob, superseded).catch(() => false)) {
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
