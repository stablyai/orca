import { retireLocalImageUrl } from './local-image-cache-pinning'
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
