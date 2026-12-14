import { useWorkspaceStatusColumns } from '../../workspace-status/presentation/use-workspace-board-statuses'
import { useMemo, useState } from 'react'
import { useAppStore } from '@/store/index'
import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import '../../worktree-list/listing/visible-worktrees'
import { computeVisibleWorktrees } from '../../worktree-list/listing/compute-visible-worktrees'
import { createLiveAgentWorktreeIdsSelector } from '@/lib/workspace/activity/worktree-activity-state'
import { getSettingsFocusedExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  getPairedDeviceIdsByEnvironment
} from '../../../../../../shared/workspace-view/workspace-creator-visibility'
import {
  getStructuredChatWorktreeIds,
  getVisibleWorktreeBrowserActivityTabs,
  getVisibleWorktreeTerminalActivityTabs
} from '../../worktree-list/listing/visible-worktree-activity-inputs'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  canHidePoppedOut,
  currentWindowKey
} from '@/lib/workspace/ownership/window-ownership-client'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import { indexHiddenProjects } from '../../../../../../shared/project/catalog/hidden-projects'

type UseVisibleWorkspaceKanbanWorktreeIdsParams = {
  repoMap: Map<string, Repo>
}

const EMPTY_WORKTREE_ID_SET: ReadonlySet<string> = new Set()
const EMPTY_SORTED_IDS: string[] = []
const EMPTY_RUNTIME_ENVIRONMENTS: AppState['runtimeEnvironments'] = []
const EMPTY_RUNTIME_STATUS_BY_ENVIRONMENT_ID: RuntimeStatuses = new Map()

export function useVisibleWorkspaceKanbanWorktreeIds({
  repoMap
}: UseVisibleWorkspaceKanbanWorktreeIdsParams): ReadonlySet<string> {
  const worktreesByRepo = useAppStore((s) => selectWorktreesByRepo(s))
  const repos = useAppStore((s) => s.repos)
  const showSleepingWorkspaces = useAppStore((s) => s.showSleepingWorkspaces)
  const rawHidePoppedOutWorkspaces = useAppStore((s) => s.hidePoppedOutWorkspaces)
  const hidePoppedOutWorkspaces = rawHidePoppedOutWorkspaces && canHidePoppedOut()
  const ownershipIndex = useWindowOwnershipIndex()
  const thisWindowKey = currentWindowKey()
  const needsWindowOwnership = !showSleepingWorkspaces || hidePoppedOutWorkspaces
  const windowOwnershipForBoard = needsWindowOwnership ? ownershipIndex : undefined
  const thisWindowKeyForBoard = needsWindowOwnership ? thisWindowKey : undefined
  const hideDefaultBranchWorkspace = useAppStore((s) => s.hideDefaultBranchWorkspace)
  const hideAutomationGeneratedWorkspaces = useAppStore((s) => s.hideAutomationGeneratedWorkspaces)
  const hideCliCreatedWorkspaces = useAppStore((s) => s.hideCliCreatedWorkspaces)
  const hideDetachedHeadWorkspaces = useAppStore((s) => s.hideDetachedHeadWorkspaces)
  const hideWorkspacesFromOtherDevices = useAppStore((s) => s.hideWorkspacesFromOtherDevices)
  const hideWorkspacesByStatus = useAppStore((s) => s.hideWorkspacesByStatus)
  const hiddenWorkspaceStatusIds = useAppStore((s) => s.hiddenWorkspaceStatusIds)
  const statusColumns = useWorkspaceStatusColumns()
  const runtimeEnvironments = useAppStore((s) =>
    s.hideWorkspacesFromOtherDevices ? s.runtimeEnvironments : EMPTY_RUNTIME_ENVIRONMENTS
  )
  const runtimeStatusByEnvironmentId = useAppStoreWithHostStatuses((s, statuses) =>
    s.hideWorkspacesFromOtherDevices ? statuses : EMPTY_RUNTIME_STATUS_BY_ENVIRONMENT_ID
  )
  const alwaysShowDefaultBranchWorkspace = useAppStore((s) => s.alwaysShowDefaultBranchWorkspace)
  const workspaceHostScope = useAppStore((s) => s.workspaceHostScope)
  const visibleWorkspaceHostIds = useAppStore((s) => s.visibleWorkspaceHostIds)
  const defaultHostId = useAppStore((s) => getSettingsFocusedExecutionHostId(s.settings))
  const filterRepoIds = useAppStore((s) => s.filterRepoIds)
  const tabsByWorktree = useAppStore((s) =>
    !showSleepingWorkspaces ? getVisibleWorktreeTerminalActivityTabs(s.tabsByWorktree) : null
  )
  const ptyIdsByTabId = useAppStore((s) => (!showSleepingWorkspaces ? s.ptyIdsByTabId : null))
  const browserTabsByWorktree = useAppStore((s) =>
    !showSleepingWorkspaces ? getVisibleWorktreeBrowserActivityTabs(s.browserTabsByWorktree) : null
  )
  const worktreeIdsWithStructuredChat = useAppStore((s) =>
    getStructuredChatWorktreeIds(
      showSleepingWorkspaces,
      s.unifiedTabsByWorktree,
      s.structuredChatSleptAtByPaneKey
    )
  )
  const agentStatusEpoch = useAppStore((s) => (!showSleepingWorkspaces ? s.agentStatusEpoch : 0))
  // Skip the shared clock for opt-out boards so they cannot evict the live-board sample.
  const agentStatusNow = showSleepingWorkspaces ? 0 : getAgentStatusEpochNow(agentStatusEpoch)
  // Recompute on epoch, not every hook ping; key on the epoch too since ticks can share a millisecond sample.
  const [selectLiveAgentWorktreeIds] = useState(createLiveAgentWorktreeIdsSelector)
  const worktreeIdsWithLiveAgent = useAppStore((s) =>
    showSleepingWorkspaces
      ? EMPTY_WORKTREE_ID_SET
      : selectLiveAgentWorktreeIds(s, tabsByWorktree, agentStatusNow)
  )

  return useMemo(() => {
    // Board status ordering differs, so pass no rank list and return an unordered visible Set.
    return new Set(
      computeVisibleWorktrees(worktreesByRepo, EMPTY_SORTED_IDS, {
        filterRepoIds,
        showSleepingWorkspaces,
        tabsByWorktree,
        ptyIdsByTabId,
        browserTabsByWorktree,
        worktreeIdsWithLiveAgent,
        worktreeIdsWithStructuredChat,
        windowOwnership: windowOwnershipForBoard,
        thisWindowKey: thisWindowKeyForBoard,
        hidePoppedOutWorkspaces,
        hideDefaultBranchWorkspace,
        hideAutomationGeneratedWorkspaces,
        hideCliCreatedWorkspaces,
        hideDetachedHeadWorkspaces,
        hideWorkspacesFromOtherDevices,
        hideWorkspacesByStatus,
        hiddenWorkspaceStatusIds,
        statusColumns,
        pairedDeviceIdsByEnvironment: hideWorkspacesFromOtherDevices
          ? getPairedDeviceIdsByEnvironment(runtimeEnvironments, runtimeStatusByEnvironmentId)
          : EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
        alwaysShowDefaultBranchWorkspace,
        repoMap,
        hiddenProjects: indexHiddenProjects(repos, defaultHostId),
        workspaceHostScope,
        visibleWorkspaceHostIds,
        defaultHostId,
        worktreeLineageById: {},
        // The board has no nested lineage; ancestor injection would reveal filtered-out parents as cards.
        injectLineageAncestors: false
      }).map(getWorktreeHostIdentity)
    )
  }, [
    browserTabsByWorktree,
    filterRepoIds,
    hideDefaultBranchWorkspace,
    hideAutomationGeneratedWorkspaces,
    hideCliCreatedWorkspaces,
    hideDetachedHeadWorkspaces,
    hideWorkspacesFromOtherDevices,
    hideWorkspacesByStatus,
    hiddenWorkspaceStatusIds,
    statusColumns,
    alwaysShowDefaultBranchWorkspace,
    workspaceHostScope,
    visibleWorkspaceHostIds,
    defaultHostId,
    ptyIdsByTabId,
    repoMap,
    repos,
    runtimeEnvironments,
    runtimeStatusByEnvironmentId,
    showSleepingWorkspaces,
    tabsByWorktree,
    worktreeIdsWithLiveAgent,
    worktreeIdsWithStructuredChat,
    windowOwnershipForBoard,
    thisWindowKeyForBoard,
    hidePoppedOutWorkspaces,
    worktreesByRepo
  ])
}
