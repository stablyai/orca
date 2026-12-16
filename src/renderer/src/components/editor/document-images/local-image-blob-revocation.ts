import {
  heldLocalImageUrls,
  reclaimHeldLocalImageUrl,
  retireLocalImageUrl
} from './local-image-cache-pinning'
import { notifyLocalImageCacheKeysListeners } from './local-image-cache-key-listeners'

export const BLOB_URL_REVOCATION_GRACE_MS = 30_000

const pendingBlobUrlRevocations = new Map<string, { key: string; revokeAt: number }>()
let pendingBlobUrlRevocationTimer: ReturnType<typeof setTimeout> | null = null

export function monotonicNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now()
}

function revokePendingBlobUrls(forceAll = false): void {
  pendingBlobUrlRevocationTimer = null
  const now = monotonicNow()
  let nextRevokeAt = Number.POSITIVE_INFINITY
  const revokedKeys: string[] = []
  for (const [url, entry] of pendingBlobUrlRevocations) {
    if (forceAll || entry.revokeAt <= now) {
      pendingBlobUrlRevocations.delete(url)
      retireLocalImageUrl(url)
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

export function scheduleBlobUrlRevocation(entries: [string, string][]): void {
  const revokeAt = monotonicNow() + BLOB_URL_REVOCATION_GRACE_MS
  for (const [key, url] of entries) {
    pendingBlobUrlRevocations.set(url, { key, revokeAt })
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
  for (const url of heldLocalImageUrls(key, blob.size)) {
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
  if (!reclaimHeldLocalImageUrl(key, url)) {
    return false
  }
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
