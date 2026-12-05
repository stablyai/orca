import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { PluginHostPanel } from '../../../../../shared/plugins/plugin-list-entry'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { openContentTabThroughLayoutOwner } from '@/runtime/workspace-layout/intents/layout-owner-content-tab-open'
import { useAppStore } from '@/store'
import { isPluginTabPanel } from '@/store/plugins/panel-tabs/plugin-tab-panels'
import type { AppState } from '@/store/types'

export type ShownPluginPanel = Pick<PluginHostPanel, 'tabKey' | 'title' | 'placement'>

/** The tab a workspace has for a panel; a workspace holds one tab per panel. */
export function findPluginPanelTab(
  state: Pick<AppState, 'unifiedTabsByWorktree'>,
  worktreeId: string,
  tabKey: string
): Tab | undefined {
  return state.unifiedTabsByWorktree[worktreeId]?.find(
    (tab) => tab.contentType === 'plugin-panel' && tab.entityId === tabKey
  )
}

/** Brings a panel tab to the front of its group. */
export function activatePluginPanelTab(worktreeId: string, tabId: string): void {
  const state = useAppStore.getState()
  const groupId = state.getTab(tabId)?.groupId
  if (groupId) {
    state.focusGroup(worktreeId, groupId)
  }
  state.activateTab(tabId, { worktreeId })
  // Why agent-session: like a room, a panel tab is the active surface by its own tab id.
  state.setActiveTabType('agent-session', worktreeId)
}

/** Opens a tab panel in a workspace (the active one by default), or shows the tab it already
 *  has there. False when there is no workspace to open it in. */
export function openPluginPanelTab(
  panel: Pick<ShownPluginPanel, 'tabKey' | 'title'>,
  target: { worktreeId?: string | null; groupId?: string } = {}
): boolean {
  const state = useAppStore.getState()
  const worktreeId = target.worktreeId ?? state.activeWorktreeId
  if (!worktreeId) {
    return false
  }
  const existing = findPluginPanelTab(state, worktreeId, panel.tabKey)
  if (existing) {
    activatePluginPanelTab(worktreeId, existing.id)
    return true
  }
  const groupId = target.groupId ?? state.activeGroupIdByWorktree[worktreeId]
  const drawHere = (tabId?: string): string =>
    state.createUnifiedTab(worktreeId, 'plugin-panel', {
      ...(tabId ? { id: tabId } : {}),
      entityId: panel.tabKey,
      label: panel.title,
      ...(groupId ? { targetGroupId: groupId } : {})
    }).id
  const ownerGroupId = ORCA_LAYOUT_OWNER_IS_MAIN
    ? (groupId ?? state.ensureWorktreeRootGroup(worktreeId))
    : undefined
  if (ownerGroupId) {
    const tabId = createNonSecureContextUuid()
    const sent = openContentTabThroughLayoutOwner(state, {
      worktreeId,
      entityId: panel.tabKey,
      command: {
        type: 'openPluginPanelTab',
        tabId,
        panelTabKey: panel.tabKey,
        groupId: ownerGroupId
      },
      facts: { label: panel.title },
      shown: (shownId) => activatePluginPanelTab(worktreeId, shownId),
      drawHere: () => drawHere(tabId)
    })
    if (sent) {
      return true
    }
  }
  activatePluginPanelTab(worktreeId, drawHere())
  return true
}

/** Shows a panel where its manifest places it: a tab of the active workspace, or the right
 *  sidebar. False when a tab panel has no workspace to open in. */
export function showPluginPanel(panel: ShownPluginPanel): boolean {
  if (isPluginTabPanel(panel)) {
    return openPluginPanelTab(panel)
  }
  const state = useAppStore.getState()
  state.setRightSidebarTab(panel.tabKey)
  state.setRightSidebarOpen(true)
  return true
}
