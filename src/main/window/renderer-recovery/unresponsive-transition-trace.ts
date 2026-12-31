import type { BrowserWindow } from 'electron'
import { isFullAppWindowKind } from '../app-window-registry'
import { askAboutStuckWindow, clearStuckWindow, markWindowStuck } from './stuck-window-prompt'
import { recordCoalescedDurableCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/durable-crash-breadcrumb'

// Coalesce hang flapping so it cannot evict the 30-entry breadcrumb ring.
export const UNRESPONSIVE_CRUMB_MIN_INTERVAL_MS = 60_000

/** Coalesced unresponsive/responsive breadcrumbs for a secondary app window. */
export function trackSecondaryWindowUnresponsive(window: BrowserWindow, windowKind: string): void {
  const windowId = window.id
  let unresponsiveSince: number | null = null
  const record = (state: 'unresponsive' | 'responsive', hungForMs?: number): void =>
    recordCoalescedDurableCrashBreadcrumb({
      name: `renderer_${state}`,
      data: { windowKind, windowId, ...(hungForMs === undefined ? {} : { hungForMs }) },
      coalesceKey: `secondary-window-renderer:${windowId}-${state}`,
      minIntervalMs: UNRESPONSIVE_CRUMB_MIN_INTERVAL_MS
    })
  const reset = (): void => {
    unresponsiveSince = null
    clearStuckWindow(window)
  }
  window.on('unresponsive', () => {
    unresponsiveSince ??= Date.now()
    record('unresponsive')
    if (isFullAppWindowKind(windowKind)) {
      markWindowStuck(window)
      void askAboutStuckWindow(window)
    }
  })
  window.on('responsive', () => {
    if (unresponsiveSince === null) {
      return
    }
    const hungForMs = Date.now() - unresponsiveSince
    reset()
    record('responsive', hungForMs)
  })
  // A crashed renderer's hang must not carry into its reloaded replacement.
  window.webContents.on('render-process-gone', reset)
  window.webContents.on('destroyed', reset)
  window.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      reset()
    }
  })
}
