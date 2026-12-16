import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { PluginHostPanel } from '../../../../../shared/plugins/plugin-list-entry'
import { canRevealPluginPanel } from './plugin-panel-launcher-availability'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { isFrameDrawnServerWorkspace } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { openContentTabThroughLayoutOwner } from '@/runtime/workspace-layout/intents/layout-owner-content-tab-open'
import { afterPendingTab } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { leaveSettingsThen } from '@/components/settings/page/settings-leave-guard'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { isPluginTabPanel } from '@/store/plugins/panel-tabs/plugin-tab-panels'
import type { AppState } from '@/store/types'
import { noteDesktopCreatedServerTab } from '@/store/workspace-layout/frames/desktop-created-server-tabs'

export type ShownPluginPanel = Pick<PluginHostPanel, 'tabKey' | 'title' | 'placement'>

type PluginPanelTabTarget = { worktreeId?: string | null; groupId?: string }

/** Finds the panel tab in this window's workspace. */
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
    appStoreActions.focusGroup(worktreeId, groupId)
  }
  appStoreActions.activateTab(tabId, { worktreeId })
  // Why agent-session: like a room, a panel tab is the active surface by its own tab id.
  appStoreActions.setActiveTabType('agent-session', worktreeId)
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
    return appStoreActions.createUnifiedTab(worktreeId, 'plugin-panel', {
      ...(tabId ? { id: tabId } : {}),
      entityId: panel.tabKey,
      label: panel.title,
      ...(groupId ? { targetGroupId: groupId } : {})
    }).id
  }
  const tabId = createNonSecureContextUuid()
  const sent = openContentTabThroughLayoutOwner(state, {
    worktreeId,
    entityId: panel.tabKey,
    command: {
      type: 'openPluginPanelTab',
      tabId,
      panelTabKey: panel.tabKey,
      groupId: groupId ?? appStoreActions.ensureWorktreeRootGroup(worktreeId)
    },
    facts: { label: panel.title },
    shown: (shownId) => activatePluginPanelTab(worktreeId, shownId),
    drawHere: () => drawHere(tabId)
  })
  if (sent) {
    return tabId
  }
  const drawnId = drawHere()
  activatePluginPanelTab(worktreeId, drawnId)
  // A paired server's frames draw this workspace and know no plugin of this desktop: the tab is
  // this desktop's own there, as a simulator tab is, and its frames must keep it.
  const environmentId = runtimeEnvironmentIdUnlessTwin(state, worktreeId)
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
  appStoreActions.setRightSidebarTab(panel.tabKey)
  appStoreActions.setRightSidebarOpen(true)
  return true
}

export async function leaveSettingsForPluginPanel(): Promise<boolean> {
  let left = false
  await leaveSettingsThen(
    () => useAppStore.getState().activeView === 'settings',
    () => {
      appStoreActions.closeSettingsPage()
      left = true
    }
  )
  return left
}

export async function showPluginPanel(panel: ShownPluginPanel): Promise<boolean> {
  const state = useAppStore.getState()
  if (!state.activeWorktreeId || !canRevealPluginPanel(state)) {
    return false
  }
  if (state.activeView === 'settings') {
    if (!(await leaveSettingsForPluginPanel())) {
      return false
    }
    const next = useAppStore.getState()
    if (next.activeWorktreeId !== state.activeWorktreeId || !canRevealPluginPanel(next)) {
      return false
    }
  }
  return revealPluginPanel(panel)
}
