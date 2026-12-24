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
import { showsProjectChats } from '../../../shared/sidebar-list/project-tree-settings'
import { isDefaultBranchWorkspace } from '../../../shared/worktree/visibility/workspace-kinds'
import { isFolderWorkspaceFromOtherDevice } from '../../../shared/workspace-view/workspace-creator-visibility'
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
    return (
      folder !== undefined &&
      inputs.hideWorkspacesFromOtherDevices &&
      isFolderWorkspaceFromOtherDevice(folder, inputs.pairedDeviceIdsByEnvironment)
    )
  }
  const known = getIndexedAllWorktrees(selectWorktreesByRepo(state)).find(
    (worktree) => worktree.id === workspaceId && !worktree.isArchived
  )
  if (!known) {
    return false
  }
  // The project tree lists a main checkout's agents as the project's Chats on any branch, so they stay audible.
  const listedAsChats =
    showsProjectChats(state.settings, state.groupBy) &&
    isDefaultBranchWorkspace(known, repoMap.get(known.repoId))
  // Use the full sidebar pass (~0.2–0.3ms/1,000 workspaces) to preserve every rule that adds rows back.
  const visibleIds = computeVisibleWorktreeIds(selectWorktreesByRepo(state), [], {
    ...inputs,
    ...(listedAsChats
      ? { hideDefaultBranchWorkspace: false, hideDetachedHeadWorkspaces: false }
      : {}),
    // Hiding a project or popped-out marker is a view choice, never a mute: its workspaces notify as if listed.
    hiddenProjects: NO_HIDDEN_PROJECTS,
    hidePoppedOutWorkspaces: false,
    filterRepoIds: [],
    workspaceHostScope: ALL_EXECUTION_HOSTS_SCOPE,
    visibleWorkspaceHostIds: null
  })
  return !visibleIds.includes(workspaceId)
}
