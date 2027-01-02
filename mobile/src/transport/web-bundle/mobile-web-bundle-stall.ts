import type { RpcClient } from '../rpc/rpc-client-contract'

// Time fetch-wide inactivity; a queued read on a slow moving link can exceed a per-request stall budget (#29697).
export const MOBILE_WEB_BUNDLE_WINDOW_STALL_MS = 30_000
// One 48 KiB window at about 0.6 KB/s.
const SLOW_WINDOW_LIMIT_MS = 90_000

/** When to look again for a window due since `quietSince`, or null once the fetch counts as stalled. */
export function nextStallCheck(
  client: Pick<RpcClient, 'getLastBulkPartAt'>,
  quietSince: number,
  lastWindowAt: number
): { delayMs: number; quietSince: number } | null {
  const now = Date.now()
  const remainingMs = (since: number): number => {
    const idleMs = now - since
    return idleMs >= 0 ? MOBILE_WEB_BUNDLE_WINDOW_STALL_MS - idleMs : 0
  }
  // Windows still arriving for another fetch on this connection mean this one waits for slots, not on a dead link.
  if (remainingMs(lastWindowAt) > 0) {
    return { delayMs: remainingMs(lastWindowAt), quietSince: now }
  }
  // Only bundle parts count: health checks and other replies arrive from a host that never sends the bundle.
  const heardMs = remainingMs(client.getLastBulkPartAt?.() ?? 0)
  const allowedMs = SLOW_WINDOW_LIMIT_MS - (now - quietSince)
  return heardMs > 0 && allowedMs > 0 ? { delayMs: Math.min(heardMs, allowedMs), quietSince } : null
}
