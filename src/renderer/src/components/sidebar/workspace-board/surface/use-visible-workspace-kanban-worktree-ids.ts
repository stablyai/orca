import { useWorkspaceStatusColumns } from '../../workspace-status/presentation/use-workspace-board-statuses'
import { useMemo, useState } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { computeVisibleWorktrees } from '@/lib/workspace/sidebar-visibility/compute-visible-worktrees'
import {
  selectUnusedBareStores,
  UNUSED_BARE_STORE_FIELDS
} from '@/lib/workspace/sidebar-visibility/unused-bare-stores'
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
} from '@/lib/workspace/sidebar-visibility/visible-worktree-activity-inputs'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  canHidePoppedOut,
  currentWindowKey
} from '@/lib/workspace/ownership/window-ownership-client'
import { useRelayedWslCopies } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-copies-in-use'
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
  const repos = useAppStoreKey('repos')
  const showSleepingWorkspaces = useAppStoreKey('showSleepingWorkspaces')
  const rawHidePoppedOutWorkspaces = useAppStoreKey('hidePoppedOutWorkspaces')
  const hidePoppedOutWorkspaces = rawHidePoppedOutWorkspaces && canHidePoppedOut()
  const relayedWslCopies = useRelayedWslCopies()
  const ownershipIndex = useWindowOwnershipIndex()
  const unusedBareStores = useAppStoreFields(UNUSED_BARE_STORE_FIELDS, (s) =>
    selectUnusedBareStores(s, ownershipIndex)
  )
  const thisWindowKey = currentWindowKey()
  const needsWindowOwnership = !showSleepingWorkspaces || hidePoppedOutWorkspaces
  const windowOwnershipForBoard = needsWindowOwnership ? ownershipIndex : undefined
  const thisWindowKeyForBoard = needsWindowOwnership ? thisWindowKey : undefined
  const hideDefaultBranchWorkspace = useAppStoreKey('hideDefaultBranchWorkspace')
  const hideAutomationGeneratedWorkspaces = useAppStoreKey('hideAutomationGeneratedWorkspaces')
  const hideCliCreatedWorkspaces = useAppStoreKey('hideCliCreatedWorkspaces')
  const hideDetachedHeadWorkspaces = useAppStoreKey('hideDetachedHeadWorkspaces')
  const hideWorkspacesFromOtherDevices = useAppStoreKey('hideWorkspacesFromOtherDevices')
  const hideWorkspacesByStatus = useAppStoreKey('hideWorkspacesByStatus')
  const hiddenWorkspaceStatusIds = useAppStoreKey('hiddenWorkspaceStatusIds')
  const statusColumns = useWorkspaceStatusColumns()
  const runtimeEnvironments = useAppStoreFields(
    ['hideWorkspacesFromOtherDevices', 'runtimeEnvironments'],
    (s) => (s.hideWorkspacesFromOtherDevices ? s.runtimeEnvironments : EMPTY_RUNTIME_ENVIRONMENTS)
  )
  const runtimeStatusByEnvironmentId = useAppStoreWithHostStatuses((s, statuses) =>
    s.hideWorkspacesFromOtherDevices ? statuses : EMPTY_RUNTIME_STATUS_BY_ENVIRONMENT_ID
  )
  const alwaysShowDefaultBranchWorkspace = useAppStoreKey('alwaysShowDefaultBranchWorkspace')
  const workspaceHostScope = useAppStoreKey('workspaceHostScope')
  const visibleWorkspaceHostIds = useAppStoreKey('visibleWorkspaceHostIds')
  const defaultHostId = useAppStoreKey('settings', (settings) =>
    getSettingsFocusedExecutionHostId(settings)
  )
  const filterRepoIds = useAppStoreKey('filterRepoIds')
  const tabsByWorktree = useAppStoreKey('tabsByWorktree', (tabsByWorktree) =>
    !showSleepingWorkspaces ? getVisibleWorktreeTerminalActivityTabs(tabsByWorktree) : null
  )
  const ptyIdsByTabId = useAppStoreKey('ptyIdsByTabId', (ptyIdsByTabId) =>
    !showSleepingWorkspaces ? ptyIdsByTabId : null
  )
  const browserTabsByWorktree = useAppStoreKey('browserTabsByWorktree', (browserTabsByWorktree) =>
    !showSleepingWorkspaces ? getVisibleWorktreeBrowserActivityTabs(browserTabsByWorktree) : null
  )
  const worktreeIdsWithStructuredChat = useAppStoreFields(
    ['unifiedTabsByWorktree', 'structuredChatSleptAtByPaneKey'],
    (s) =>
      getStructuredChatWorktreeIds(
        showSleepingWorkspaces,
        s.unifiedTabsByWorktree,
        s.structuredChatSleptAtByPaneKey
      )
  )
  const agentStatusEpoch = useAppStoreKey('agentStatusEpoch', (agentStatusEpoch) =>
    !showSleepingWorkspaces ? agentStatusEpoch : 0
  )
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
        relayedWslCopies,
        unusedBareStores,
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
    relayedWslCopies,
    unusedBareStores,
    worktreesByRepo
  ])
}
