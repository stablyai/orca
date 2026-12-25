import { resolveGroupTab } from '../../../shared/workspace-layout/client-views/workspace-layout-views'
import type { DesktopLayoutView } from '../../../shared/workspace-layout/persistence/workspace-layout-beside'
import type { PublishedWorkspaceLayout } from '../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceVisibleTabType } from '../../../shared/workspace-layout/tab-groups/tab-types'
import type { PureClientTabSelection } from '../../../shared/workspace-session/pure-client-desktop-overlay'

export type LastSeenTabSelection = {
  groups: DesktopLayoutView['groups'][string]
  activeGroupId?: string
  shown?: { tabId: string; type: WorkspaceVisibleTabType; fileId?: string; browserTabId?: string }
}

/** What this desktop last showed in one workspace, falling back for tabs that are gone. */
export function lastSeenTabSelection(
  layout: PublishedWorkspaceLayout,
  selection: PureClientTabSelection | undefined
): LastSeenTabSelection {
  const tabsById = new Map(layout.tabs.map((tab) => [tab.id, tab]))
  const groups: LastSeenTabSelection['groups'] = {}
  for (const group of layout.groups) {
    const saved = selection?.groups[group.id]
    const { activeTabId, recentTabIds } = resolveGroupTab(
      group.tabIds.filter((id) => tabsById.has(id)),
      saved && { activeTabId: saved.activeTabId, recentTabIds: [...saved.recentTabIds] }
    )
    groups[group.id] = {
      activeTabId,
      recentTabIds:
        activeTabId && !recentTabIds.includes(activeTabId)
          ? [...recentTabIds, activeTabId]
          : recentTabIds
    }
  }
  const activeGroupId =
    selection?.activeGroupId && groups[selection.activeGroupId]
      ? selection.activeGroupId
      : layout.groups[0]?.id
  const shownId = (activeGroupId && groups[activeGroupId]?.activeTabId) ?? layout.tabs[0]?.id
  const tab = shownId ? tabsById.get(shownId) : undefined
  if (!tab) {
    return { groups, activeGroupId }
  }
  switch (tab.kind) {
    case 'terminal':
      return { groups, activeGroupId, shown: { tabId: tab.entityId, type: 'terminal' } }
    case 'agent-session':
    case 'simulator':
      return { groups, activeGroupId, shown: { tabId: tab.id, type: tab.kind } }
    case 'browser': {
      const shown = { tabId: tab.id, type: tab.kind, browserTabId: tab.entityId }
      return { groups, activeGroupId, shown }
    }
    case 'check-details':
    case 'conflict-review':
    case 'diff':
    case 'editor':
    case 'git-graph':
    case 'pull-request':
    case 'room':
      return {
        groups,
        activeGroupId,
        shown: { tabId: tab.id, type: 'editor', fileId: tab.entityId }
      }
  }
}
