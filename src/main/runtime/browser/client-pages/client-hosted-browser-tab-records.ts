// Layout owner: a windowless server keeps a tab record for each page a paired desktop runs; these remove the records no desktop will come back for.

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { CLIENT_HOSTED_BROWSER_PAGE_MAX_AGE_MS } from '../../../../shared/workspace-session/client-hosted-browser-page-record'
import type { ServeBrowserTabs } from '../headless/serve-browser-tabs'
import { getRuntimeBrowserPageRegistry } from './runtime-browser-page-registry'

type ClientHostedTabsRuntime = {
  serveBrowserTabs: Pick<ServeBrowserTabs, 'closeClientHostedTabs'>
  retireRuntimeOwnedBrowserSessionTab(worktreeId: string, browserPageId: string): boolean | void
}

/** Unpairing a desktop removes its pages and its own tabs: nothing else can host or close them (L317). */
export function forgetPairedDeviceBrowserTabs(
  runtime: ClientHostedTabsRuntime,
  pairedDeviceId: string
): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  const registry = getRuntimeBrowserPageRegistry(runtime)
  for (const page of registry.everyPage()) {
    if (
      page.pairedDeviceId === pairedDeviceId &&
      registry.retirePage(page.browserPageId, page.placement)
    ) {
      runtime.retireRuntimeOwnedBrowserSessionTab(page.workspaceId, page.browserPageId)
    }
  }
  runtime.serveBrowserTabs.closeClientHostedTabs(
    (clientHost) => clientHost.pairedDeviceId === pairedDeviceId
  )
}

/** After rehydration: a page record no saved page row backs, or a desktop's own tab it has not
 *  re-adopted for the client-hosted age limit, is gone. */
export function dropUnhostedClientBrowserTabs(
  runtime: ClientHostedTabsRuntime,
  now: number = Date.now()
): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  const registry = getRuntimeBrowserPageRegistry(runtime)
  runtime.serveBrowserTabs.closeClientHostedTabs((clientHost, pageIds) =>
    clientHost.desktopOnly
      ? now - clientHost.savedAt > CLIENT_HOSTED_BROWSER_PAGE_MAX_AGE_MS
      : !pageIds.some((pageId) => registry.getPage(pageId) !== undefined)
  )
}
