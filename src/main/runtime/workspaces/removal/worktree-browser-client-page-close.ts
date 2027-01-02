import { closeRuntimeBrowserClientPage } from '../../browser/client-pages/runtime-browser-client-page-creation'
import { releaseRuntimeBrowserClientPageRecord } from '../../browser/client-pages/runtime-browser-client-page-release'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import type { RuntimeBrowserPart } from '../../browser/runtime-browser-part'
import type { RuntimeKey } from '../../construction/runtime-key'
import { toWireWorkspaceId } from '../../session-tabs/person/person-workspace-target'

/** Its teammates' own workspaces' pages go with it. Only the lease command reaches retained client webviews; host messages lack workspace scope. Drop runtime records even without acknowledgement so path-id reuse cannot republish dead tabs or recreate unreachable pages. */
export function closeClientHostedBrowserPagesForWorktree(
  key: RuntimeKey,
  browser: Pick<RuntimeBrowserPart, 'hostLeases' | 'retireRuntimeOwnedBrowserSessionTab'>,
  worktreeId: string
): void {
  const pages = getRuntimeBrowserPageRegistry(key)
  const openPages = pages
    .everyPage()
    // A workspace's own pages, and a Home's its teammates' own workspaces hold too.
    .filter(
      (page) =>
        page.workspaceId === worktreeId || toWireWorkspaceId(page.workspaceId) === worktreeId
    )
  if (openPages.length === 0) {
    return
  }
  for (const page of openPages) {
    // A page still being restored closes through its own cleanup.
    if (!browser.hostLeases.cancelClientPageInitialization(page.browserPageId, page.placement)) {
      void closeRuntimeBrowserClientPage(browser.hostLeases, {
        browserPageId: page.browserPageId,
        placement: page.placement
      }).catch((error) => {
        console.warn('[browser-host-lease] removed worktree could not close its client page:', {
          browserPageId: page.browserPageId,
          worktreeId,
          error
        })
      })
    }
    releaseRuntimeBrowserClientPageRecord(pages, page.browserPageId, page.placement, (...row) =>
      browser.retireRuntimeOwnedBrowserSessionTab(...row)
    )
  }
}
