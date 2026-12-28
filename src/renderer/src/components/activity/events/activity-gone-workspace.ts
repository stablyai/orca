// A deleted bot's home or a removed folder or worktree can leave agent rows behind that nothing can open.
// Only a loaded catalog proves that: a standalone terminal or a host still loading is never "gone".
import type { AppState } from '@/store/types'
import {
  workspaceCatalogConfirmsAbsence,
  type WorkspaceCatalogAbsenceState
} from '@/store/workspaces/catalog/workspace-catalog-absence'
import {
  activityTabHostsOf,
  resolveActivityExecutionHostId
} from '@/lib/workspace/activity/activity-tab-hosts'
import { findIndexedRepoOwner } from '@/lib/workspace/ownership/repo-owner-index'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { tabHasLivePty } from '#shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import {
  hasUnsettledOrchestrationDispatch,
  type AgentStatusEntry,
  type AgentStatusOrchestrationContext
} from '#shared/agent-status/contracts/agent-status-types'
import { activityCatalogConnections } from './activity-catalog-connections'

export function activityCatalogConfirmsAbsence(
  state: WorkspaceCatalogAbsenceState,
  workspaceId: string,
  hostId: ExecutionHostId
): boolean {
  const scope = parseWorkspaceKey(workspaceId)
  // A chat can resolve to the wrong host, so a folder another host still lists is not gone.
  if (
    scope?.type === 'folder' &&
    selectFolderWorkspaces(state).some((folder) => folder.id === scope.folderWorkspaceId)
  ) {
    return false
  }
  return workspaceCatalogConfirmsAbsence(state, workspaceId, hostId)
}

/** Whether a pane of a workspace its catalog no longer has is dropped: unless something still runs there. */
export function isAbandonedActivityPane(pane: {
  workspaceId: string
  entry: AgentStatusEntry
  hasTabHost: boolean
  hasLivePty: boolean
  orchestration: readonly (AgentStatusOrchestrationContext | undefined)[]
  worktreeMap: ReadonlyMap<string, unknown>
  repos: readonly Repo[] | undefined
}): boolean {
  const { workspaceId, entry } = pane
  if (
    pane.hasLivePty ||
    (entry.structuredHostOwned && entry.state !== 'done') ||
    pane.orchestration.some(hasUnsettledOrchestrationDispatch)
  ) {
    return false
  }
  return Boolean(
    parseWorkspaceKey(workspaceId)?.type === 'folder' ||
    // A chat with no tab host can report a null connection on either a local or a paired repo.
    entry.connectionId !== null ||
    pane.hasTabHost ||
    (!pane.worktreeMap.has(workspaceId) &&
      findIndexedRepoOwner(pane.repos, getRepoIdFromWorktreeId(workspaceId)))
  )
}

/** The same for the badge and the rail dot, which count panes without building their rows. */
export function isAbandonedActivityRow(
  state: AppState,
  workspaceId: string,
  entry: AgentStatusEntry
): boolean {
  const worktreeMap = getIndexedWorktreeMap(selectWorktreesByRepo(state))
  if (worktreeMap.has(workspaceId)) {
    return false
  }
  const tab = state.agentStatusByPaneKey.projection.row(entry.paneKey)?.tab
  const tabs = state.unifiedTabsByWorktree[workspaceId]
  const tabHosts = tabs && activityTabHostsOf(tabs)
  const hostId = resolveActivityExecutionHostId(tab?.id ?? '', entry, tab?.ptyId, tabHosts)
  return (
    hostId !== undefined &&
    !state.getKnownWorktreeById(workspaceId, hostId) &&
    activityCatalogConfirmsAbsence(state, workspaceId, hostId) &&
    isAbandonedActivityPane({
      workspaceId,
      entry,
      hasTabHost: Boolean(tab && tabHosts?.get(tab.id)),
      hasLivePty: Boolean(tab && tabHasLivePty(state.ptyIdsByTabId, tab.id)),
      orchestration: [entry.orchestration, state.runtimeAgentOrchestrationByPaneKey[entry.paneKey]],
      worktreeMap,
      repos: state.repos
    })
  )
}

/** Everything `isAbandonedActivityRow` reads, for a memo that the status epoch alone would leave stale.
 *  Its connections change with host statuses, so a hook must subscribe to those too. */
export function abandonedActivityRowInputs(state: AppState): readonly unknown[] {
  return [
    selectWorktreesByRepo(state),
    selectDetectedWorktreesByRepo(state),
    selectFolderWorkspaces(state),
    state.folderWorkspaceCatalogByHost,
    state.worktreeCatalogAuthorityByRepoHost,
    activityCatalogConnections(state),
    state.repos,
    state.projectGroups,
    state.unifiedTabsByWorktree,
    state.ptyIdsByTabId,
    state.runtimeAgentOrchestrationByPaneKey,
    state.runtimeEnvironments,
    state.sshConnectionStates,
    state.environmentSshStateEpoch,
    state.removedRuntimeEnvironmentIds,
    state.floatingWorkspacePath
  ]
}
