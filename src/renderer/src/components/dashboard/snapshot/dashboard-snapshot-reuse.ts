import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type {
  DashboardCard,
  DashboardSnapshot
} from '../../../../../shared/agent-status/presentation/dashboard-snapshot'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusProjection } from '@/store/slices/agent-status/projection/agent-status-projection'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { DashboardSnapshotInput } from './build-dashboard-snapshot'
import type { DashboardCardContext } from './dashboard-card-context'
import { getTranslationScope } from '@/i18n/i18n'
import { getAppLiveTabTitleStore } from '@/store/keyed-subscriptions/live-tab-title-store'
import type { ShownTabTitles } from './dashboard-card-labels'
import type { ActiveDashboardWorkspace } from '@/store/slices/agent-status/projection/dashboard-snapshot-workspaces'

export type DashboardWorkspaceBuild = {
  start: number
  rows: Map<
    string,
    {
      row: DashboardAgentRow
      status: AgentStatusEntry | undefined
      activationStatus: AgentStatusEntry | undefined
      card: DashboardCard
    }
  >
  cards: DashboardCard[]
  context: DashboardCardContext | undefined
}

export type DashboardSnapshotReuse = {
  inputs: readonly unknown[]
  projection?: AgentStatusProjection
  cursor: number
  activeWorktrees: ActiveDashboardWorkspace[]
  workspaces: Map<ActiveDashboardWorkspace, DashboardWorkspaceBuild>
  workspacesById: Map<string, ActiveDashboardWorkspace[]>
  owners: Map<string, Set<string>>
  shownTabTitles: ShownTabTitles
  filterOptions: DashboardSnapshot['filterOptions']
  snapshot?: DashboardSnapshot
}

export function createDashboardSnapshotReuse(): DashboardSnapshotReuse {
  return {
    inputs: [],
    cursor: 0,
    activeWorktrees: [],
    workspaces: new Map(),
    workspacesById: new Map(),
    owners: new Map(),
    shownTabTitles: new Map(),
    filterOptions: undefined
  }
}

/** Whether a card shows a live tab title that has since changed; `tabIds` narrows the check. */
export function shownTabTitlesChanged(
  { shownTabTitles }: DashboardSnapshotReuse,
  tabIds: Iterable<string> = shownTabTitles.keys()
): boolean {
  const liveTitles = getAppLiveTabTitleStore()?.terminalTitles
  for (const tabId of tabIds) {
    if (shownTabTitles.has(tabId) && shownTabTitles.get(tabId) !== liveTitles?.get(tabId)) {
      return true
    }
  }
  return false
}

/** The agents that changed since the last build, or null when it cannot be reused. */
export function reusableChangedKeys(
  reuse: DashboardSnapshotReuse,
  inputs: readonly unknown[],
  projection: AgentStatusProjection
): ReadonlySet<string> | null {
  const statusOnly =
    reuse.projection === projection &&
    inputs.length === reuse.inputs.length &&
    inputs.every((value, index) => value === reuse.inputs[index]) &&
    !shownTabTitlesChanged(reuse)
  return statusOnly ? projection.changesSince(reuse.cursor) : null
}

/** Every non-status input invalidates host, review and workspace context together; live tab titles are checked by `shownTabTitlesChanged`. */
export function dashboardSnapshotReuseInputs(state: DashboardSnapshotInput): unknown[] {
  return [
    getTranslationScope(),
    state.chatNames,
    state.repos,
    selectWorktreesByRepo(state),
    state.tabsByWorktree,
    state.unifiedTabsByWorktree,
    state.migrationUnsupportedByPtyId,
    state.runtimeAgentOrchestrationByPaneKey,
    state.remoteAgentOrchestrationByHost,
    state.terminalLayoutsByTabId,
    state.ptyIdsByTabId,
    state.runtimePaneTitlesByTabId,
    state.acknowledgedAgentsByPaneKey,
    state.settings,
    state.hostedReviewCache,
    state.prCache,
    state.workspaceStatuses,
    selectDetectedWorktreesByRepo(state),
    selectFolderWorkspaces(state),
    state.projectGroups,
    state.sshTargetLabels,
    state.sshConnectionStates,
    state.sshStateByEnvironment,
    state.runtimeStatusByEnvironmentId,
    state.restoredRuntimeHostIdByWorkspaceSessionKey,
    state.runtimeEnvironments,
    state.runtimeEnvironmentCatalogHydrated,
    state.removedRuntimeEnvironmentIds,
    state.paneForegroundAgentByPaneKey,
    state.agentLaunchConfigByPaneKey,
    state.activeWorktreeId,
    state.activeWorkspaceExecutionHostId
  ]
}
