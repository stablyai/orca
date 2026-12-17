import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import type { PluginHostPanel } from '../../../../../shared/plugins/plugin-list-entry'
import { canRevealPluginPanel } from './plugin-panel-launcher-availability'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import {
  isTabGroupMoving,
  isTabWindowReturning
} from '@/lib/workspace/ownership/pending-tab-group-moves'
import { resolveUnifiedTabCreatePlacement } from '@/store/slices/tabs/tabs-create-placement'
import { isFrameDrawnServerWorkspace } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { openContentTabThroughLayoutOwner } from '@/runtime/workspace-layout/intents/layout-owner-content-tab-open'
import { selectWorkspaceShown } from '@/lib/workspace/creation/worktree-creation-surface'
import {
  afterPendingTab,
  isTabClosePending
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { leaveSettingsThen } from '@/components/settings/page/settings-leave-guard'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import {
  collectPluginTabPanels,
  isPluginTabPanel
} from '@/store/plugins/panel-tabs/plugin-tab-panels'
import type { AppState } from '@/store/types'
import { noteDesktopCreatedServerTab } from '@/store/workspace-layout/frames/desktop-created-server-tabs'

export type ShownPluginPanel = Pick<PluginHostPanel, 'tabKey' | 'title' | 'placement'>

type PluginPanelTabTarget = { worktreeId?: string | null; groupId?: string }
type PluginPanelTabResult = 'shown' | 'not_shown' | 'unavailable' | 'busy'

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

function isCurrentPanelTab(worktreeId: string, tabKey: string, tabId: string): boolean {
  const state = useAppStore.getState()
  return (
    selectWorkspaceShown(state, worktreeId) &&
    findPluginPanelTab(state, worktreeId, tabKey)?.id === tabId &&
    !isTabClosePending(tabId)
  )
}

function panelDestinationMoving(state: AppState, worktreeId: string, groupId?: string): boolean {
  if (isTabWindowReturning()) {
    return true
  }
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const placement = resolveUnifiedTabCreatePlacement({
    groups,
    tabs: state.unifiedTabsByWorktree[worktreeId] ?? [],
    activeGroupId: state.activeGroupIdByWorktree[worktreeId],
    targetGroupId: groupId,
    lookupWorktrees: () => []
  })
  const destination = placement.groupId ?? groups[0]?.id
  return !!destination && isTabGroupMoving(worktreeId, destination)
}

async function createPluginPanelTab(
  panel: Pick<ShownPluginPanel, 'tabKey' | 'title'>,
  worktreeId: string,
  targetGroupId?: string
): Promise<PluginPanelTabResult> {
  const state = useAppStore.getState()
  const groupId = targetGroupId ?? state.activeGroupIdByWorktree[worktreeId]
  if (panelDestinationMoving(state, worktreeId, groupId)) {
    return 'busy'
  }
  let blocked = false
  const drawHere = (tabId?: string): string | null => {
    // Why re-read: an earlier open may have drawn the tab while main was answering this one.
    const current = useAppStore.getState()
    const drawn = findPluginPanelTab(current, worktreeId, panel.tabKey)
    if (drawn) {
      activatePluginPanelTab(worktreeId, drawn.id)
      return drawn.id
    }
    if (panelDestinationMoving(current, worktreeId, groupId)) {
      blocked = true
      return null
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
    shown: (shownId) => {
      if (isCurrentPanelTab(worktreeId, panel.tabKey, shownId)) {
        activatePluginPanelTab(worktreeId, shownId)
      }
    },
    drawHere: () =>
      selectWorkspaceShown(useAppStore.getState(), worktreeId) ? drawHere(tabId) : null
  })
  if (sent) {
    const result = await panelTabResult(worktreeId, panel.tabKey, tabId)
    return blocked ? 'busy' : result
  }
  const drawnId = drawHere()
  if (drawnId === null) {
    return 'busy'
  }
  activatePluginPanelTab(worktreeId, drawnId)
  // A paired server's frames draw this workspace and know no plugin of this desktop: the tab is
  // this desktop's own there, as a simulator tab is, and its frames must keep it.
  const environmentId = runtimeEnvironmentIdUnlessTwin(state, worktreeId)
  if (environmentId && isFrameDrawnServerWorkspace(environmentId, worktreeId)) {
    noteDesktopCreatedServerTab(environmentId, worktreeId, drawnId)
  }
  return panelTabResult(worktreeId, panel.tabKey, drawnId)
}

async function panelTabResult(
  worktreeId: string,
  tabKey: string,
  tabId: string
): Promise<PluginPanelTabResult> {
  const shownId = await new Promise<string | null>((resolve) => afterPendingTab(tabId, resolve))
  if (shownId === null) {
    return 'unavailable'
  }
  return isCurrentPanelTab(worktreeId, tabKey, shownId) ? 'shown' : 'not_shown'
}

/** Main can accept an open before a stalled frame reaches this window. */
export async function requestPluginPanelTab(
  panel: Pick<ShownPluginPanel, 'tabKey' | 'title'>,
  target: PluginPanelTabTarget = {}
): Promise<PluginPanelTabResult> {
  const state = useAppStore.getState()
  const worktreeId = target.worktreeId ?? state.activeWorktreeId
  if (!worktreeId || !selectWorkspaceShown(state, worktreeId)) {
    return 'unavailable'
  }
  const existing = findPluginPanelTab(state, worktreeId, panel.tabKey)
  if (existing && isTabClosePending(existing.id)) {
    // A close can either drop or keep the tab. Re-read after its selection cleanup.
    await new Promise<void>((resolve) => afterPendingTab(existing.id, () => resolve()))
    const current = collectPluginTabPanels(usePluginPanelsStore.getState().plugins).find(
      (candidate) => candidate.tabKey === panel.tabKey
    )
    return current ? requestPluginPanelTab(current, { ...target, worktreeId }) : 'unavailable'
  }
  if (existing) {
    activatePluginPanelTab(worktreeId, existing.id)
    return panelTabResult(worktreeId, panel.tabKey, existing.id)
  }
  return createPluginPanelTab(panel, worktreeId, target.groupId)
}

export async function openPluginPanelTab(
  panel: Pick<ShownPluginPanel, 'tabKey' | 'title'>,
  target: PluginPanelTabTarget = {}
): Promise<PluginPanelTabResult> {
  const result = await requestPluginPanelTab(panel, target)
  if (result === 'busy') {
    toast.error(translate('tabWindow.busy', 'This workspace is already moving between windows.'))
  }
  return result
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
  if (isPluginTabPanel(panel)) {
    return (await openPluginPanelTab(panel)) === 'shown'
  }
  appStoreActions.setRightSidebarTab(panel.tabKey)
  appStoreActions.setRightSidebarOpen(true)
  return true
}
