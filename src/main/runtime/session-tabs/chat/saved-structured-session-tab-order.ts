// Lazy-free saved group/order read for switch-off windowless chat-tab restoration and projection.

import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { defaultAgentChatLabel } from '../../../../shared/agent-session/conversation-naming/agent-session-chat-label'
import { isReopenedChatTabId } from '../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import type { RuntimeMobileSessionAgentTab } from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabGroup } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { resolveGroupTab } from '../../../../shared/workspace-layout/client-views/workspace-layout-views'
import { editorTabFile } from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type { TabGroupLayoutNode } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type {
  LayoutTab,
  WorkspaceLayout
} from '../../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { pruneGroupLayout } from '../../../../shared/workspace-session/workspace-session-terminal-tab-close'
import type { MainSessionTabRows } from '../layout/main-session-tab-rows'
import { mobileChatTabId } from './agent-session-tab-identity'
import { loadChatTabLayout } from './agent-session-tab-layout'

function publishedOrderId(tab: LayoutTab): string {
  if (tab.kind !== 'agent-session') {
    return tab.id
  }
  return isReopenedChatTabId(tab.id) ? tab.id : mobileChatTabId(tab.entityId)
}

function groupsInOrder(workspace: WorkspaceLayout): WorkspaceLayout['groups'] {
  const ids: string[] = []
  const visit = (node: TabGroupLayoutNode | undefined): void => {
    if (node?.type === 'leaf') {
      ids.push(node.groupId)
    } else if (node) {
      visit(node.first)
      visit(node.second)
    }
  }
  visit(workspace.groupLayout)
  const placed = ids.flatMap((id) => workspace.groups.filter((group) => group.id === id))
  return [...placed, ...workspace.groups.filter((group) => !placed.includes(group))]
}

function publishedTabType(
  tab: LayoutTab,
  workspace: WorkspaceLayout,
  browserTabIds: ReadonlySet<string>
): MainSessionTabRows['activeTabType'] {
  switch (tab.kind) {
    case 'terminal':
      return collectLayoutLeafIdsInOrder(tab.panes.root).length > 0 ? 'terminal' : null
    case 'editor': {
      const view = workspace.editorViews?.[tab.id]
      if (view?.view.mode === 'markdown-preview') {
        return 'markdown'
      }
      return editorTabFile(workspace, tab.entityId) ? 'file' : null
    }
    case 'diff':
      return editorTabFile(workspace, tab.entityId) ? 'file' : null
    case 'browser':
      return browserTabIds.has(tab.entityId) ? 'browser' : null
    case 'agent-session':
      return tab.agentSessionAgent ? 'agent-session' : null
    case 'check-details':
    case 'conflict-review':
    case 'git-graph':
    case 'room':
    case 'simulator':
      return null
  }
}

export function readSavedStructuredSessionTabOrder(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  worktreeId: string
): MainSessionTabRows | undefined {
  const { layout, desktopView, facts } = loadChatTabLayout(hostId, session, worktreeId).loaded
  const workspace = layout.workspaces[worktreeId]
  if (!workspace) {
    return undefined
  }
  const orderedGroups = groupsInOrder(workspace)
  const savedActiveGroupId = desktopView.activeGroupIdByWorktree?.[worktreeId]
  const activeGroupId =
    savedActiveGroupId &&
    workspace.groups.some((group) => group.id === savedActiveGroupId && group.tabOrder.length > 0)
      ? savedActiveGroupId
      : (orderedGroups.find((group) => group.tabOrder.length > 0)?.id ?? null)

  const byId = new Map(workspace.tabs.map((tab) => [tab.id, tab]))
  const browserTabIds = new Set(Object.keys(facts.browserTabs))
  const groupViews = Object.fromEntries(
    workspace.groups.map((group) => [
      group.id,
      resolveGroupTab(group.tabOrder, desktopView.groups[worktreeId]?.[group.id])
    ])
  )
  const activeRawTabId = activeGroupId ? (groupViews[activeGroupId]?.activeTabId ?? null) : null
  const tabs: RuntimeMobileSessionAgentTab[] = []
  const tabGroups: RuntimeMobileSessionTabGroup[] = []

  for (const group of orderedGroups) {
    const tabOrder: string[] = []
    for (const tabId of group.tabOrder) {
      const tab = byId.get(tabId)
      if (!tab || publishedTabType(tab, workspace, browserTabIds) === null) {
        continue
      }
      const orderId = publishedOrderId(tab)
      tabOrder.push(orderId)
      if (tab.kind === 'agent-session' && tab.agentSessionAgent) {
        tabs.push({
          type: 'agent-session',
          id: orderId,
          title:
            tab.customTitle?.trim() ||
            facts.tabLabels[worktreeId]?.[tab.id] ||
            defaultAgentChatLabel(tab.agentSessionAgent),
          sessionId: tab.entityId,
          agent: tab.agentSessionAgent,
          ...(tab.color != null ? { color: tab.color } : {}),
          ...(tab.isPinned ? { isPinned: true } : {}),
          isActive: activeRawTabId === tab.id
        })
      }
    }
    if (tabOrder.length === 0) {
      continue
    }
    const shown = new Set(tabOrder)
    const groupView = groupViews[group.id]
    const activeTab = groupView?.activeTabId ? byId.get(groupView.activeTabId) : undefined
    const activeId = activeTab ? publishedOrderId(activeTab) : null
    tabGroups.push({
      id: group.id,
      activeTabId: activeId && shown.has(activeId) ? activeId : null,
      tabOrder,
      recentTabIds: (groupView?.recentTabIds ?? []).flatMap((id) => {
        const recent = byId.get(id)
        const published = recent ? publishedOrderId(recent) : null
        return published && shown.has(published) ? [published] : []
      })
    })
  }

  const activeTab = activeRawTabId ? byId.get(activeRawTabId) : undefined
  const activeType = activeTab ? publishedTabType(activeTab, workspace, browserTabIds) : null
  const activeShownId = activeType && activeTab ? publishedOrderId(activeTab) : null
  const tabGroupLayout =
    tabGroups.length > 0
      ? pruneGroupLayout(workspace.groupLayout, new Set(tabGroups.map((group) => group.id)))
      : undefined

  return {
    worktree: worktreeId,
    activeGroupId,
    activeTabId: activeShownId,
    activeTabType: activeType,
    ...(tabGroups.length > 0 ? { tabGroups } : {}),
    ...(tabGroupLayout ? { tabGroupLayout } : {}),
    tabs
  }
}
