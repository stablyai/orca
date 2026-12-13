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
import type { DashboardAgentRow } from '../rows/dashboard-agent-row'
import type { DashboardSnapshotInput } from './build-dashboard-snapshot'
import type { DashboardCardContext } from './dashboard-card-context'
import { getTranslationScope } from '@/i18n/i18n'
import { getAppLiveTabTitleStore } from '@/store/keyed-subscriptions/live-tab-title-store'
import type { ActiveDashboardWorkspace } from './dashboard-snapshot-workspaces'
import { replaceDashboardCards } from './dashboard-card-changes'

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
  bot?: DashboardCard['bot']
}

export type DashboardSnapshotReuse = {
  inputs: readonly unknown[]
  projection?: AgentStatusProjection
  cursor: number
  activeWorktrees: ActiveDashboardWorkspace[]
  workspaces: Map<ActiveDashboardWorkspace, DashboardWorkspaceBuild>
  workspacesById: Map<string, ActiveDashboardWorkspace[]>
  owners: Map<string, Set<string>>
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
    filterOptions: undefined
  }
}

export function updateDashboardSnapshotReuse(
  reuse: DashboardSnapshotReuse,
  snapshot: DashboardSnapshot,
  activeWorktrees: ActiveDashboardWorkspace[],
  nextWorkspaces: Map<ActiveDashboardWorkspace, DashboardWorkspaceBuild>,
  dirtyWorktrees: ReadonlySet<string> | null
): void {
  if (!dirtyWorktrees) {
    reuse.owners.clear()
  } else {
    for (const worktreeId of dirtyWorktrees) {
      for (const workspace of reuse.workspacesById.get(worktreeId) ?? []) {
        for (const [key, row] of reuse.workspaces.get(workspace)?.rows ?? []) {
          for (const source of row.row.activationPaneKey
            ? [key, row.row.activationPaneKey]
            : [key]) {
            const owners = reuse.owners.get(source)
            owners?.delete(worktreeId)
            if (!owners?.size) {
              reuse.owners.delete(source)
            }
          }
        }
      }
    }
  }
  for (const [workspace, built] of nextWorkspaces) {
    const worktreeId = workspace.worktree.id
    for (const [key, row] of built.rows) {
      for (const source of row.row.activationPaneKey ? [key, row.row.activationPaneKey] : [key]) {
        const owners = reuse.owners.get(source) ?? new Set<string>()
        owners.add(worktreeId)
        reuse.owners.set(source, owners)
      }
    }
  }
  if (dirtyWorktrees && reuse.snapshot) {
    const replacements = new Map<number, DashboardCard>()
    let stablePositions = true
    for (const [workspace, next] of nextWorkspaces) {
      const prior = reuse.workspaces.get(workspace)!
      if (
        next.cards.length !== prior.cards.length ||
        next.cards.some((card, index) => card.paneKey !== prior.cards[index].paneKey)
      ) {
        stablePositions = false
      } else {
        next.cards.forEach((card, index) => {
          if (card !== prior.cards[index]) {
            replacements.set(next.start + index, card)
          }
        })
      }
      reuse.workspaces.set(workspace, next)
    }
    if (stablePositions) {
      snapshot.cards = replaceDashboardCards(reuse.snapshot.cards, replacements)
      snapshot.repoIconsByRepoId = reuse.snapshot.repoIconsByRepoId ?? {}
    } else {
      const cards: DashboardCard[] = []
      const repoIconsByRepoId: NonNullable<DashboardSnapshot['repoIconsByRepoId']> = {}
      for (const workspace of activeWorktrees) {
        const built = reuse.workspaces.get(workspace)!
        built.start = cards.length
        cards.push(...built.cards)
        if (built.cards.length) {
          repoIconsByRepoId[workspace.projectId] = workspace.repoIcon
        }
      }
      snapshot.cards = cards
      snapshot.repoIconsByRepoId = repoIconsByRepoId
    }
  } else {
    reuse.workspaces = nextWorkspaces
  }
  reuse.activeWorktrees = activeWorktrees
  reuse.filterOptions = snapshot.filterOptions
  reuse.snapshot = snapshot
}

/** Every non-status input invalidates host, review, title and workspace context together. */
export function dashboardSnapshotReuseInputs(state: DashboardSnapshotInput): unknown[] {
  return [
    getTranslationScope(),
    state.chatNames,
    state.botCatalog,
    state.botFolderAncestors,
    state.botLineage,
    state.workspaceLineageByChildKey,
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
    getAppLiveTabTitleStore()?.getVersion() ?? 0,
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
