import type { BrowserWindow } from 'electron'
import type { CrashReportBreadcrumbData } from '../../../shared/crash-reporting/crash-reporting'
import { recordCoalescedDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'
import { describeFocusedTarget } from '../../diagnostics/focused-target-snapshot'
import { describeStalledInFlightRpcCalls } from '../../observability/slow-rpc-trace'

// No Electron runtime imports: browser guest protection is reachable from the plain-Node backend.
// Coalesce hang flapping so it cannot evict the 30-entry breadcrumb ring.
export const UNRESPONSIVE_CRUMB_MIN_INTERVAL_MS = 60_000

export type UnresponsiveTransitionRecorder = {
  onUnresponsive: () => void
  onResponsive: () => void
  reset: () => void
}

/** Coalesced unresponsive/responsive breadcrumbs with focus and stalled in-flight RPC context. */
export function createUnresponsiveTransitionRecorder(
  prefix: 'renderer' | 'guest',
  key: string,
  data: CrashReportBreadcrumbData,
  now: () => number = Date.now
): UnresponsiveTransitionRecorder {
  let unresponsiveSince: number | null = null
  const record = (state: 'unresponsive' | 'responsive', extra: CrashReportBreadcrumbData): void =>
    recordCoalescedDurableCrashBreadcrumb({
      name: `${prefix}_${state}`,
      data: { ...data, ...extra, ...describeFocusedTarget() },
      coalesceKey: `${key}-${state}`,
      minIntervalMs: UNRESPONSIVE_CRUMB_MIN_INTERVAL_MS
    })
  return {
    onUnresponsive: () => {
      unresponsiveSince ??= now()
      record('unresponsive', describeStalledInFlightRpcCalls())
    },
    onResponsive: () => {
      if (unresponsiveSince === null) {
        return
      }
      const hungForMs = now() - unresponsiveSince
      unresponsiveSince = null
      record('responsive', { hungForMs })
    },
    reset: () => {
      unresponsiveSince = null
    }
  }
}

export function trackSecondaryWindowUnresponsive(window: BrowserWindow, windowKind: string): void {
  const windowId = window.id
  const recorder = createUnresponsiveTransitionRecorder(
    'renderer',
    `secondary-window-renderer:${windowId}`,
    { windowKind, windowId }
  )
  window.on('unresponsive', recorder.onUnresponsive)
  window.on('responsive', recorder.onResponsive)
  // A crashed renderer's hang must not carry into its reloaded replacement.
  window.webContents.on('render-process-gone', recorder.reset)
  window.webContents.on('destroyed', recorder.reset)
}
