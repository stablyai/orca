import type { ClientPageList } from './runtime-browser-client-page'
import {
  sameRuntimeBrowserPlacement,
  type RuntimeBrowserClientPlacement
} from '#shared/browser/client-hosting/runtime-browser-placement'
import type { RuntimeBrowserPageRegistry } from './runtime-browser-page-registry'

/** Retire on workspace removal or unrecoverable placement loss; lease fences retain via retainRuntimeBrowserClientPageRecord. Newer placements survive stale release. */
export function releaseRuntimeBrowserClientPageRecord(
  pages: RuntimeBrowserPageRegistry,
  browserPageId: string,
  placement: RuntimeBrowserClientPlacement,
  retireRow: (workspaceId: string, browserPageId: string) => void
): boolean {
  const page = pages.getPage(browserPageId)
  if (!page || !pages.retirePage(browserPageId, placement)) {
    return false
  }
  retireRow(page.workspaceId, browserPageId)
  return true
}

/** Retain dead placement identity for same-host recovery while releasing routing/capacity; browserTabClose can retire without the absent host.
 * Retained rows occupy the 256-page registry indefinitely: only close, workspace removal or failed recovery frees them; no TTL/reaper exists. */
export function retainRuntimeBrowserClientPageRecord(
  pages: RuntimeBrowserPageRegistry,
  browserPageId: string,
  placement: RuntimeBrowserClientPlacement,
  notifyPageList: (page: ClientPageList) => void
): boolean {
  const page = pages.getPage(browserPageId)
  if (!page || !sameRuntimeBrowserPlacement(page.placement, placement)) {
    return false
  }
  // Republish undrivable retained pages to clear transient loading state.
  notifyPageList(pages.updatePage(browserPageId, page.placement, { loading: false }))
  return true
}
