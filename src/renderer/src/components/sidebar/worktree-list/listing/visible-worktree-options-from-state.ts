import { selectSidebarLineageParentIdentities } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { getSettingsFocusedExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getWorktreeIdsWithLiveAgent } from '@/lib/workspace/activity/worktree-activity-state'
import type { useAppStore } from '@/store/index'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getWorktreeIdsWithStructuredChat } from './visible-worktree-activity-inputs'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  getPairedDeviceIdsByEnvironment
} from '../../../../../../shared/workspace-view/workspace-creator-visibility'
import type { VisibleWorktreeOptions } from './compute-visible-worktrees'
import { MAIN_WINDOW_KEY } from '../../../../../../shared/window-ownership/window-claims'
import {
  canHidePoppedOut,
  currentWindowKey
} from '@/lib/workspace/ownership/window-ownership-client'
import { getWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { indexHiddenProjects } from '../../../../../../shared/project/catalog/hidden-projects'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { createHostMatchingRepoOf } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-index'

/** Isolate store reads so sidebar, palette and keyboard shortcuts can share the pure visibility filter. */
export function buildVisibleWorktreeOptionsFromState(
  state: ReturnType<typeof useAppStore.getState>,
  statuses: RuntimeStatuses,
  repoMap: Map<string, Repo>
): VisibleWorktreeOptions {
  const defaultHostId = getSettingsFocusedExecutionHostId(state.settings)
  const windowKind = typeof window !== 'undefined' ? window.api?.ownership?.windowKind : undefined
  const thisWindowKey =
    windowKind === 'workspace' || windowKind === 'tab' ? MAIN_WINDOW_KEY : currentWindowKey()
  const actsAsMain = canHidePoppedOut({ effectiveWindowKey: thisWindowKey })
  return {
    filterRepoIds: state.filterRepoIds,
    filterProjectGroupIds: state.filterProjectGroupIds,
    showSleepingWorkspaces: state.showSleepingWorkspaces,
    tabsByWorktree: state.tabsByWorktree,
    ptyIdsByTabId: state.ptyIdsByTabId,
    browserTabsByWorktree: state.browserTabsByWorktree,
    worktreeIdsWithLiveAgent: getWorktreeIdsWithLiveAgent(
      state.agentStatusByPaneKey,
      state.tabsByWorktree,
      Date.now()
    ),
    worktreeIdsWithStructuredChat: getWorktreeIdsWithStructuredChat(
      state.unifiedTabsByWorktree,
      state.structuredChatSleptAtByPaneKey
    ),
    windowOwnership: getWindowOwnershipIndex(),
    thisWindowKey,
    hidePoppedOutWorkspaces: state.hidePoppedOutWorkspaces === true && actsAsMain,
    hideDefaultBranchWorkspace: state.hideDefaultBranchWorkspace,
    hideAutomationGeneratedWorkspaces: state.hideAutomationGeneratedWorkspaces,
    hideCliCreatedWorkspaces: state.hideCliCreatedWorkspaces,
    hideDetachedHeadWorkspaces: state.hideDetachedHeadWorkspaces,
    hideWorkspacesFromOtherDevices: state.hideWorkspacesFromOtherDevices,
    pairedDeviceIdsByEnvironment: state.hideWorkspacesFromOtherDevices
      ? getPairedDeviceIdsByEnvironment(state.runtimeEnvironments, statuses)
      : EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
    alwaysShowDefaultBranchWorkspace: state.alwaysShowDefaultBranchWorkspace,
    repoMap,
    hiddenProjects: indexHiddenProjects(state.repos, defaultHostId),
    workspaceHostScope: state.workspaceHostScope,
    visibleWorkspaceHostIds: state.visibleWorkspaceHostIds,
    defaultHostId,
    worktreeLineageById: state.worktreeLineageById,
    folderGroupIdByWorkspaceId: new Map(
      selectFolderWorkspaces(state).map((workspace) => [workspace.id, workspace.projectGroupId])
    ),
    repoOf: createHostMatchingRepoOf(state.repos, repoMap),
    lineageParentIdentities: selectSidebarLineageParentIdentities(state, statuses),
    preserveLineageParentOrder: state.sortBy === 'manual'
  }
}
