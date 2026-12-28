// Layout owner: a windowless server keeps a tab record for each page a paired desktop runs; these remove the records no desktop will come back for.

import type { RuntimeKey } from '../../construction/runtime-key'
import type { RuntimeBrowserPart } from '../runtime-browser-part'
import { getRuntimeBrowserPageRegistry } from './runtime-browser-page-registry'

type ClientHostedTabsRuntime = RuntimeKey & {
  parts: {
    browser: Pick<RuntimeBrowserPart, 'serveBrowserTabs' | 'retireRuntimeOwnedBrowserSessionTab'>
  }
}

/** Unpairing a desktop removes its pages and its own tabs: nothing else can host or close them. */
export function forgetPairedDeviceBrowserTabs(
  runtime: ClientHostedTabsRuntime,
  pairedDeviceId: string
): void {
  const registry = getRuntimeBrowserPageRegistry(runtime)
  for (const page of registry.everyPage()) {
    if (
      page.pairedDeviceId === pairedDeviceId &&
      registry.retirePage(page.browserPageId, page.placement)
    ) {
      runtime.parts.browser.retireRuntimeOwnedBrowserSessionTab(
        page.workspaceId,
        page.browserPageId
      )
    }
  }
  runtime.parts.browser.serveBrowserTabs.closeClientHostedTabs(
    (clientHost) => clientHost.pairedDeviceId === pairedDeviceId,
    true
  )
}

/** After rehydration: drop hosted page records no saved page row backs, and keep older desktop-only tabs. */
export function dropUnhostedClientBrowserTabs(runtime: ClientHostedTabsRuntime): void {
  const registry = getRuntimeBrowserPageRegistry(runtime)
  runtime.parts.browser.serveBrowserTabs.closeClientHostedTabs(
    (clientHost, pageIds) =>
      !clientHost.desktopOnly && !pageIds.some((pageId) => registry.getPage(pageId) !== undefined)
  )
  runtime.parts.browser.serveBrowserTabs.keepDesktopTabs()
}
