// A paired desktop's own browser tab (its page in that desktop's webview) is recorded by the server but drawn only by that desktop (L315).

import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { pruneGroupLayout } from '../../../../../shared/workspace-session/workspace-session-terminal-tab-close'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'

/** Main's own frames hide every tab another desktop hosts; a paired server's, only other desktops' own tabs. */
export function hostedTabsHiddenBy(target: RuntimeClientTarget): 'desktopOnly' | 'everyHosted' {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return 'desktopOnly'
  }
  return target.kind === 'local' ? 'everyHosted' : 'desktopOnly'
}

/**
 * Another desktop's own browser tab is that desktop's alone: this one never draws it. In this
 * desktop's own layout, any tab another desktop hosts is drawn by its client row instead.
 */
export function withoutOtherDesktopsOwnTabs(
  layout: PublishedWorkspaceLayout,
  ownHostClientId: string | null,
  hides: 'desktopOnly' | 'everyHosted' = 'desktopOnly'
): PublishedWorkspaceLayout {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return layout
  }
  const hidden = new Set(
    layout.browserTabs.flatMap((tab) =>
      tab.clientHost &&
      (tab.clientHost.desktopOnly || hides === 'everyHosted') &&
      tab.clientHost.browserHostClientId !== ownHostClientId
        ? [tab.id]
        : []
    )
  )
  if (hidden.size === 0) {
    return layout
  }
  const tabIds = new Set(
    layout.tabs.flatMap((tab) =>
      tab.kind === 'browser' && hidden.has(tab.entityId) ? [tab.id] : []
    )
  )
  // A group these tabs alone filled goes too, or this desktop draws an empty pane for it.
  const groups = layout.groups.flatMap((group) => {
    const kept = group.tabIds.filter((id) => !tabIds.has(id))
    return kept.length === 0 && group.tabIds.length > 0 ? [] : [{ ...group, tabIds: kept }]
  })
  const { groupLayout, ...rest } = layout
  const tree =
    groups.length < layout.groups.length
      ? pruneGroupLayout(groupLayout, new Set(groups.map((group) => group.id)))
      : groupLayout
  return {
    ...rest,
    ...(tree ? { groupLayout: tree } : {}),
    groups,
    tabs: layout.tabs.filter((tab) => !tabIds.has(tab.id)),
    browserTabs: layout.browserTabs.filter((tab) => !hidden.has(tab.id))
  }
}
