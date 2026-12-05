import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { PluginHostPanel } from '../../../../../shared/plugins/plugin-list-entry'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { isFrameDrawnServerWorkspace } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { openContentTabThroughLayoutOwner } from '@/runtime/workspace-layout/intents/layout-owner-content-tab-open'
import { afterPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { leaveSettingsThen } from '@/components/settings/page/settings-leave-guard'
import { useAppStore } from '@/store'
import { isPluginTabPanel } from '@/store/plugins/panel-tabs/plugin-tab-panels'
import type { AppState } from '@/store/types'
import { noteDesktopCreatedServerTab } from '@/store/workspace-layout/frames/desktop-created-server-tabs'

export type ShownPluginPanel = Pick<PluginHostPanel, 'tabKey' | 'title' | 'placement'>

type PluginPanelTabTarget = { worktreeId?: string | null; groupId?: string }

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

/** The tab the panel has or is asked for (main may still be drawing it), or null with no workspace. */
function beginPluginPanelTabOpen(
  panel: Pick<ShownPluginPanel, 'tabKey' | 'title'>,
  target: PluginPanelTabTarget
): string | null {
  const state = useAppStore.getState()
  const worktreeId = target.worktreeId ?? state.activeWorktreeId
  if (!worktreeId) {
    return null
  }
  const existing = findPluginPanelTab(state, worktreeId, panel.tabKey)
  if (existing) {
    activatePluginPanelTab(worktreeId, existing.id)
    return existing.id
  }
  const groupId = target.groupId ?? state.activeGroupIdByWorktree[worktreeId]
  const drawHere = (tabId?: string): string => {
    // Why re-read: an earlier open may have drawn the tab while main was answering this one.
    const drawn = findPluginPanelTab(useAppStore.getState(), worktreeId, panel.tabKey)
    if (drawn) {
      activatePluginPanelTab(worktreeId, drawn.id)
      return drawn.id
    }
    return state.createUnifiedTab(worktreeId, 'plugin-panel', {
      ...(tabId ? { id: tabId } : {}),
      entityId: panel.tabKey,
      label: panel.title,
      ...(groupId ? { targetGroupId: groupId } : {})
    }).id
  }
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    const tabId = createNonSecureContextUuid()
    const sent = openContentTabThroughLayoutOwner(state, {
      worktreeId,
      entityId: panel.tabKey,
      command: {
        type: 'openPluginPanelTab',
        tabId,
        panelTabKey: panel.tabKey,
        groupId: groupId ?? state.ensureWorktreeRootGroup(worktreeId)
      },
      facts: { label: panel.title },
      shown: (shownId) => activatePluginPanelTab(worktreeId, shownId),
      drawHere: () => drawHere(tabId)
    })
    if (sent) {
      return tabId
    }
  }
  const drawnId = drawHere()
  activatePluginPanelTab(worktreeId, drawnId)
  // A paired server's frames draw this workspace and know no plugin of this desktop: the tab is
  // this desktop's own there, as a simulator tab is, and its frames must keep it.
  const environmentId = ORCA_LAYOUT_OWNER_IS_MAIN
    ? runtimeEnvironmentIdUnlessTwin(state, worktreeId)
    : null
  if (environmentId && isFrameDrawnServerWorkspace(environmentId, worktreeId)) {
    noteDesktopCreatedServerTab(environmentId, worktreeId, drawnId)
  }
  return drawnId
}

/** Opens a tab panel in a workspace (the active one by default), or shows the tab it already
 *  has there. False when there is no workspace to open it in. */
export function openPluginPanelTab(
  panel: Pick<ShownPluginPanel, 'tabKey' | 'title'>,
  target: PluginPanelTabTarget = {}
): boolean {
  return beginPluginPanelTabOpen(panel, target) !== null
}

/** As `openPluginPanelTab`, settling once the tab is drawn: false too when main refused it. */
export function openPluginPanelTabAndWait(
  panel: Pick<ShownPluginPanel, 'tabKey' | 'title'>,
  target: PluginPanelTabTarget = {}
): Promise<boolean> {
  const tabId = beginPluginPanelTabOpen(panel, target)
  if (!tabId) {
    return Promise.resolve(false)
  }
  return new Promise((resolve) => afterPendingTab(tabId, (shownId) => resolve(shownId !== null)))
}

function revealPluginPanel(panel: ShownPluginPanel): boolean {
  if (isPluginTabPanel(panel)) {
    return openPluginPanelTab(panel)
  }
  const state = useAppStore.getState()
  state.setRightSidebarTab(panel.tabKey)
  state.setRightSidebarOpen(true)
  return true
}

/** Shows a panel where its manifest places it: a tab of the active workspace, or the right
 *  sidebar. False when a tab panel has no workspace to open in. */
export function showPluginPanel(panel: ShownPluginPanel): boolean {
  const onSettings = (): boolean => useAppStore.getState().activeView === 'settings'
  if (!onSettings()) {
    return revealPluginPanel(panel)
  }
  // Settings covers the workspace, so it is left first: after its discard check, which may ask
  // the person; Cancel leaves Settings and the panel as they are.
  void leaveSettingsThen(onSettings, () => {
    useAppStore.getState().closeSettingsPage()
    revealPluginPanel(panel)
  })
  return true
}
