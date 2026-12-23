import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { ALL_EXECUTION_HOSTS_SCOPE } from '../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { sidebarHasActiveFilters } from '@/components/sidebar/worktree-list/controls/sidebar-filter-actions'
import { computeVisibleWorktreeIds } from '@/components/sidebar/worktree-list/listing/compute-visible-worktrees'
import { buildVisibleWorktreeOptionsFromState } from '@/components/sidebar/worktree-list/listing/visible-worktree-options-from-state'
import { NO_HIDDEN_PROJECTS } from '../../../shared/project/catalog/hidden-projects'
import { selectVisibleSidebarFolderWorkspaces } from '../../../shared/sidebar-list/hosts/visible-folder-workspaces'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

/** Apply sidebar kind filters with project/host filters lifted so lineage and host twins follow sidebar visibility. Muting suppresses unread/banner/sound/push.
 * Fail open until settings/UI and terminal reconnect hydrate, or when the workspace is unknown; restored rows otherwise look asleep. */
export function isWorkspaceNotificationMutedBySidebarFilters(
  state: AppState,
  statuses: RuntimeStatuses,
  workspaceId: string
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
    const folder = selectFolderWorkspaces(state).find((item) => item.id === scope.folderWorkspaceId)
    // The sidebar's own folder pass with host filters lifted, so every Hide switch mutes alike.
    return (
      folder !== undefined &&
      selectVisibleSidebarFolderWorkspaces({
        folderWorkspaces: [folder],
        projectGroups: state.projectGroups,
        visibleHostIdSet: null,
        defaultHostId: inputs.defaultHostId,
        filters: inputs,
        pairedDeviceIdsByEnvironment: inputs.pairedDeviceIdsByEnvironment,
        workspaceStatuses: state.workspaceStatuses
      }).length === 0
    )
  }
  const known = getIndexedAllWorktrees(selectWorktreesByRepo(state)).some(
    (worktree) => worktree.id === workspaceId && !worktree.isArchived
  )
  if (!known) {
    return false
  }
  // Use the full sidebar pass (~0.2–0.3ms/1,000 workspaces) to preserve every rule that adds rows back.
  const visibleIds = computeVisibleWorktreeIds(selectWorktreesByRepo(state), [], {
    ...inputs,
    // Hiding a project or popped-out marker is a view choice, never a mute: its workspaces notify as if listed.
    hiddenProjects: NO_HIDDEN_PROJECTS,
    hidePoppedOutWorkspaces: false,
    filterRepoIds: [],
    workspaceHostScope: ALL_EXECUTION_HOSTS_SCOPE,
    visibleWorkspaceHostIds: null
  })
  return !visibleIds.includes(workspaceId)
}
