import type { BrowserWindow } from 'electron'
import { recordCoalescedDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { describeFocusedTarget } from '../../diagnostics/focused-target-snapshot'
import { describeStalledInFlightRpcCalls } from '../../observability/slow-rpc-trace'

// No Electron runtime imports: browser guest protection is reachable from the plain-Node backend.
// Coalesce hang flapping so it cannot evict the 30-entry breadcrumb ring.
export const UNRESPONSIVE_CRUMB_MIN_INTERVAL_MS = 60_000

/** Trace coalesced unresponsive/responsive transitions on secondary windows with focus and in-flight RPC context. */
export function trackSecondaryWindowUnresponsive(
  window: BrowserWindow,
  windowKind: string,
  now: () => number = Date.now
): void {
  const windowId = window.id
  let unresponsiveSince: number | null = null

  window.on('unresponsive', () => {
    if (unresponsiveSince === null) {
      unresponsiveSince = now()
    }
    recordCoalescedDurableCrashBreadcrumb({
      name: 'renderer_unresponsive',
      data: {
        windowKind,
        windowId,
        ...describeFocusedTarget(),
        ...describeStalledInFlightRpcCalls()
      },
      coalesceKey: `secondary-window-renderer-unresponsive:${windowId}`,
      minIntervalMs: UNRESPONSIVE_CRUMB_MIN_INTERVAL_MS
    })
  })

  window.on('responsive', () => {
    if (unresponsiveSince === null) {
      return
    }
    const hungForMs = now() - unresponsiveSince
    unresponsiveSince = null
    recordCoalescedDurableCrashBreadcrumb({
      name: 'renderer_responsive',
      data: {
        windowKind,
        windowId,
        hungForMs,
        ...describeFocusedTarget()
      },
      coalesceKey: `secondary-window-renderer-responsive:${windowId}`,
      minIntervalMs: UNRESPONSIVE_CRUMB_MIN_INTERVAL_MS
    })
  })

  window.webContents.on('destroyed', () => {
    unresponsiveSince = null
  })
}

/** Create coalesced unresponsive/responsive breadcrumb recorders for a browser guest webview. */
export function createBrowserGuestUnresponsiveRecorder(
  guestWebContentsId: number,
  now: () => number = Date.now
): { onUnresponsive: () => void; onResponsive: () => void; reset: () => void } {
  let unresponsiveSince: number | null = null
  return {
    onUnresponsive: () => {
      if (unresponsiveSince === null) {
        unresponsiveSince = now()
      }
      recordCoalescedDurableCrashBreadcrumb({
        name: 'guest_unresponsive',
        data: {
          guestWebContentsId,
          ...describeFocusedTarget(),
          ...describeStalledInFlightRpcCalls()
        },
        coalesceKey: `browser-guest-unresponsive:${guestWebContentsId}`,
        minIntervalMs: UNRESPONSIVE_CRUMB_MIN_INTERVAL_MS
      })
    },
    onResponsive: () => {
      if (unresponsiveSince === null) {
        return
      }
      const hungForMs = now() - unresponsiveSince
      unresponsiveSince = null
      recordCoalescedDurableCrashBreadcrumb({
        name: 'guest_responsive',
        data: {
          guestWebContentsId,
          hungForMs,
          ...describeFocusedTarget()
        },
        coalesceKey: `browser-guest-responsive:${guestWebContentsId}`,
        minIntervalMs: UNRESPONSIVE_CRUMB_MIN_INTERVAL_MS
      })
    },
    reset: () => {
      unresponsiveSince = null
    }
  }
}
