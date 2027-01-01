import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type {
  DashboardCard,
  DashboardSnapshot
} from '#shared/agent-status/presentation/dashboard-snapshot'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { AgentStatusProjection } from '@/store/slices/agent-status/projection/agent-status-projection'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import type { DashboardSnapshotInput } from './build-dashboard-snapshot'
import { replaceDashboardCards } from './dashboard-card-changes'
import type { DashboardCardContext } from './dashboard-card-context'
import { getTranslationScope } from '@/i18n/i18n'
import { getAppLiveTabTitleStore } from '@/store/keyed-subscriptions/live-tab-title-store'
import type { ShownTabTitles } from './dashboard-card-labels'
import type { ActiveDashboardWorkspace } from '@/store/slices/agent-status/projection/dashboard-snapshot-workspaces'

export type DashboardWorkspaceBuild = {
  /** Where its cards start on the board, once laid out. */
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

type DashboardWorkspaceBuilds = Map<ActiveDashboardWorkspace, DashboardWorkspaceBuild>

type DashboardCardLayout = Required<Pick<DashboardSnapshot, 'cards' | 'repoIconsByRepoId'>>

export type DashboardSnapshotReuse = {
  inputs: readonly unknown[]
  projection?: AgentStatusProjection
  cursor: number
  activeWorktrees: ActiveDashboardWorkspace[]
  workspaces: DashboardWorkspaceBuilds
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

/** Drop retained inputs, workspace builds, row caches, and snapshots when a bridge closes or unmounts. */
export function resetDashboardSnapshotReuse(reuse: DashboardSnapshotReuse): void {
  reuse.inputs = []
  reuse.projection = undefined
  reuse.cursor = 0
  reuse.activeWorktrees = []
  reuse.workspaces.clear()
  reuse.workspacesById.clear()
  reuse.owners.clear()
  reuse.shownTabTitles.clear()
  reuse.filterOptions = undefined
  reuse.snapshot = undefined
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

/** The workspaces showing any of the changed agents, now or at the last build. */
export function dirtyDashboardWorktrees(
  reuse: DashboardSnapshotReuse,
  projection: AgentStatusProjection,
  changedKeys: ReadonlySet<string>
): Set<string> {
  const dirty = new Set<string>()
  for (const key of changedKeys) {
    for (const worktreeId of reuse.owners.get(key) ?? []) {
      dirty.add(worktreeId)
    }
    const worktreeId = projection.rowWorktree(key)
    if (worktreeId) {
      dirty.add(worktreeId)
    }
  }
  return dirty
}

function cardSourceKeys({ rows }: DashboardWorkspaceBuild): string[] {
  return [...rows].flatMap(([key, { row }]) =>
    row.activationPaneKey ? [key, row.activationPaneKey] : [key]
  )
}

/** Files each built card under its workspace, so a later change to its agent finds what to rebuild. */
function refileCardOwners(
  { owners, workspaces }: DashboardSnapshotReuse,
  built: DashboardWorkspaceBuilds
): void {
  for (const workspace of built.keys()) {
    const prior = workspaces.get(workspace)
    for (const key of prior ? cardSourceKeys(prior) : []) {
      const worktreeIds = owners.get(key)
      worktreeIds?.delete(workspace.worktree.id)
      if (!worktreeIds?.size) {
        owners.delete(key)
      }
    }
  }
  for (const [workspace, build] of built) {
    for (const key of cardSourceKeys(build)) {
      const worktreeIds = owners.get(key) ?? new Set<string>()
      worktreeIds.add(workspace.worktree.id)
      owners.set(key, worktreeIds)
    }
  }
}

/** Lists every workspace's cards in order, noting where each workspace starts. */
export function layOutDashboardCards(
  builds: Iterable<readonly [ActiveDashboardWorkspace, DashboardWorkspaceBuild]>
): DashboardCardLayout {
  const cards: DashboardCard[] = []
  const repoIconsByRepoId: DashboardCardLayout['repoIconsByRepoId'] = {}
  for (const [workspace, build] of builds) {
    build.start = cards.length
    cards.push(...build.cards)
    if (build.cards.length) {
      repoIconsByRepoId[workspace.projectId] = workspace.repoIcon
    }
  }
  return { cards, repoIconsByRepoId }
}

/** Remembers a full build as the one later partial rebuilds start from. */
export function rememberFullDashboardBuild(
  reuse: DashboardSnapshotReuse,
  activeWorktrees: ActiveDashboardWorkspace[],
  built: DashboardWorkspaceBuilds
): void {
  reuse.owners.clear()
  refileCardOwners(reuse, built)
  reuse.workspacesById.clear()
  for (const workspace of activeWorktrees) {
    const occurrences = reuse.workspacesById.get(workspace.worktree.id) ?? []
    occurrences.push(workspace)
    reuse.workspacesById.set(workspace.worktree.id, occurrences)
  }
  reuse.workspaces = built
  reuse.activeWorktrees = activeWorktrees
}

/** Takes in rebuilt workspaces: cards are replaced in place unless one came, went or moved. */
export function applyRebuiltWorkspaces(
  reuse: DashboardSnapshotReuse,
  snapshot: DashboardSnapshot,
  built: DashboardWorkspaceBuilds
): DashboardCardLayout {
  refileCardOwners(reuse, built)
  const replacements = new Map<number, DashboardCard>()
  let stablePositions = true
  for (const [workspace, next] of built) {
    const priorCards = reuse.workspaces.get(workspace)?.cards ?? []
    stablePositions &&=
      next.cards.length === priorCards.length &&
      next.cards.every((card, index) => card.paneKey === priorCards[index].paneKey)
    next.cards.forEach((card, index) => {
      if (card !== priorCards[index]) {
        replacements.set(next.start + index, card)
      }
    })
    reuse.workspaces.set(workspace, next)
  }
  return stablePositions
    ? {
        cards: replaceDashboardCards(snapshot.cards, replacements),
        repoIconsByRepoId: snapshot.repoIconsByRepoId ?? {}
      }
    : layOutDashboardCards(
        reuse.activeWorktrees.map((workspace) => [workspace, reuse.workspaces.get(workspace)!])
      )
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
