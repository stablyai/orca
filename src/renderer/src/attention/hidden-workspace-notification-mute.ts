import type { AppState } from '@/store/types'
import type { Worktree } from '#shared/worktree/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '#shared/folder-workspaces/folder-workspace-host-id'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { sidebarHasActiveFilters } from '@/lib/workspace/sidebar-visibility/sidebar-filter-actions'
import { computeVisibleWorktrees } from '@/lib/workspace/sidebar-visibility/compute-visible-worktrees'
import { buildVisibleWorktreeOptionsFromState } from '@/lib/workspace/sidebar-visibility/visible-worktree-options-from-state'
import { NO_HIDDEN_PROJECTS } from '../../../shared/project/catalog/hidden-projects'
import { selectVisibleSidebarFolderWorkspaces } from '#shared/sidebar-list/hosts/visible-folder-workspaces'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

/** Same-id rows on other hosts are other workspaces: the event's host picks its rows (none when its
 *  row isn't loaded, so the event is unknown); a hostless event counts every twin. */
function rowsOfEvent<T>(
  rows: T[],
  hostOf: (row: T) => ExecutionHostId,
  host?: ExecutionHostId | null
): T[] {
  return host ? rows.filter((row) => hostOf(row) === host) : rows
}

/** Apply sidebar kind filters with project/host filters lifted so lineage and host twins follow sidebar visibility. Muting suppresses unread/banner/sound/push.
 * Muted only when every row of the event (see `rowsOfEvent`) is hidden.
 * Fail open until settings/UI and terminal reconnect hydrate, or when the workspace is unknown; restored rows otherwise look asleep. */
export function isWorkspaceNotificationMutedBySidebarFilters(
  state: AppState,
  statuses: RuntimeStatuses,
  workspaceId: string,
  executionHostId?: ExecutionHostId | null
): boolean {
  if (
    state.settings?.notifications?.notifyHiddenWorkspaces !== false ||
    !state.persistedUIReady ||
    !state.workspaceSessionReady ||
    !sidebarHasActiveFilters(state, { ignorePoppedOut: true })
  ) {
    return false
  }
  const repoMap = getIndexedRepoMap(state.repos)
  const inputs = buildVisibleWorktreeOptionsFromState(state, statuses, repoMap)
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    const folders = rowsOfEvent(
      selectFolderWorkspaces(state).filter((item) => item.id === scope.folderWorkspaceId),
      (folder) => getFolderWorkspaceHostId(folder, state.projectGroups),
      executionHostId
    )
    // The sidebar's own folder pass with host filters lifted, so every Hide switch mutes alike.
    return (
      folders.length > 0 &&
      selectVisibleSidebarFolderWorkspaces({
        folderWorkspaces: folders,
        projectGroups: state.projectGroups,
        visibleHostIdSet: null,
        defaultHostId: inputs.defaultHostId,
        filters: inputs,
        pairedDeviceIdsByEnvironment: inputs.pairedDeviceIdsByEnvironment,
        workspaceStatuses: state.workspaceStatuses
      }).length === 0
    )
  }
  const hostOf = (worktree: Worktree): ExecutionHostId =>
    getWorktreeExecutionHostId(worktree, repoMap.get(worktree.repoId), inputs.defaultHostId)
  const rows = rowsOfEvent(
    getIndexedAllWorktrees(selectWorktreesByRepo(state)).filter(
      (worktree) => worktree.id === workspaceId && !worktree.isArchived
    ),
    hostOf,
    executionHostId
  )
  if (rows.length === 0) {
    return false
  }
  // Use the full sidebar pass (~0.2–0.3ms/1,000 workspaces) to preserve every rule that adds rows back.
  const visible = computeVisibleWorktrees(selectWorktreesByRepo(state), [], {
    ...inputs,
    // Hiding a project, popped-out marker or unused bare store is a view choice, never a mute: its workspaces notify as if listed.
    hiddenProjects: NO_HIDDEN_PROJECTS,
    unusedBareStores: undefined,
    hidePoppedOutWorkspaces: false,
    filterRepoIds: [],
    workspaceHostScope: ALL_EXECUTION_HOSTS_SCOPE,
    visibleWorkspaceHostIds: null
  })
  const hosts = new Set(rows.map(hostOf))
  return !visible.some((worktree) => worktree.id === workspaceId && hosts.has(hostOf(worktree)))
}
