// A paired desktop's own browser tab (its page in that desktop's webview) is recorded by the server but drawn only by that desktop (L315).

import { withoutHiddenBrowserTabs } from '../../../../../shared/workspace-layout/published-layout/hidden-browser-tabs'
import { isHiddenHostedBrowserTab } from '../../../../../shared/browser/client-hosting/browser-tab-visibility'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { LayoutContentFacts } from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'

/** Main's own frames hide every tab another desktop hosts; a paired server's, only other desktops' own tabs. */
export function hostedTabsHiddenBy(target: RuntimeClientTarget): 'desktopOnly' | 'everyHosted' {
  return target.kind === 'local' ? 'everyHosted' : 'desktopOnly'
}

/**
 * Another desktop's own browser tab is that desktop's alone: this one never draws it. In this
 * desktop's own layout, any tab another desktop hosts is drawn by its client row instead.
 */
export function withoutOtherDesktopsOwnTabs(
  layout: PublishedWorkspaceLayout,
  ownHostClientId: string | null,
  hides: 'desktopOnly' | 'everyHosted' = 'desktopOnly',
  desktopFacts?: LayoutContentFacts,
  workspaceKey: string = layout.worktreeId
): PublishedWorkspaceLayout {
  let hidden: Set<string> | null = null
  const view = { ownHostClientId, hides }
  for (const tab of layout.browserTabs) {
    const host = tab.clientHost
    // A paired server retains placement, but only the desktop knows whether the page still exists.
    if (
      isHiddenHostedBrowserTab(host, view) ||
      (desktopFacts &&
        host?.desktopOnly &&
        !desktopFacts.browserTabs[workspaceKey]?.[tab.id] &&
        !layout.browserTabStates?.[tab.id] &&
        !layout.browserPagesByWorkspace?.[tab.id]?.length)
    ) {
      hidden ??= new Set()
      hidden.add(tab.id)
    }
  }
  return hidden ? withoutHiddenBrowserTabs(layout, hidden) : layout
}
