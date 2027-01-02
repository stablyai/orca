import { selectSidebarLineageParentIdentities } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import {
  indexHiddenProjects,
  NO_HIDDEN_PROJECTS
} from '../../../../../../shared/project/catalog/hidden-projects'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { shallow } from '@/store/shallow'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import { createLiveAgentWorktreeIdsSelector } from '@/lib/workspace/activity/worktree-activity-state'
import {
  buildDesktopWorkspaceRowFactReader,
  type DesktopWorkspaceRowFactInputs
} from '@/lib/workspace/sidebar-visibility/desktop-workspace-row-facts'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { WorktreeLineage } from '../../../../../../shared/worktree/lineage-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { createIncrementalVisibleWorktreesTracker } from './incremental-visible-worktrees'
import {
  EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT,
  getPairedDeviceIdsByEnvironment
} from '../../../../../../shared/workspace-view/workspace-creator-visibility'
import {
  getVisibleWorktreeBrowserActivityTabs,
  getVisibleWorktreeTerminalActivityTabs,
  getStructuredChatWorktreeIds,
  getWorktreeIdsWithLivePty
} from '@/lib/workspace/sidebar-visibility/visible-worktree-activity-inputs'
import type { WorkspaceSortBy as SortBy } from '../../../../../../shared/workspace-view/workspace-row-sort'
import type { SidebarWorktreeFilters } from './use-filters'
import { useReusedArrayIdentity } from '@/lib/list-interaction/use-reused-array-identity'
import { useSleepingSweepRetention } from '@/lib/workspace/sidebar-visibility/use-sleeping-sweep-retention'
import {
  selectUnusedBareStores,
  UNUSED_BARE_STORE_FIELDS
} from '@/lib/workspace/sidebar-visibility/unused-bare-stores'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useRelayedWslCopies } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-copies-in-use'
import { useBotHiddenWorktreeIdentities } from '@/components/bots/workspaces/use-bot-listed-worktree-identities'
import {
  canHidePoppedOut,
  currentWindowKey
} from '@/lib/workspace/ownership/window-ownership-client'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import {
  readHiddenVmCheckouts,
  subscribeHiddenVmCheckouts
} from '@/runtime/ephemeral-vm/vm-create-hidden-checkouts'

const EMPTY_WORKTREE_ID_SET: ReadonlySet<string> = new Set()
const EMPTY_WORKTREE_IDS: readonly string[] = []

function createSidebarPairedDeviceIdsSelector(enabled: boolean) {
  let inputs: readonly unknown[] = []
  let result = EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT
  return (state: AppState, statuses: RuntimeStatuses): ReadonlyMap<string, string> => {
    if (!enabled) {
      return EMPTY_PAIRED_DEVICE_IDS_BY_ENVIRONMENT
    }
    const nextInputs = [state.runtimeEnvironments, statuses]
    if (shallow(inputs, nextInputs)) {
      return result
    }
    inputs = nextInputs
    const next = getPairedDeviceIdsByEnvironment(state.runtimeEnvironments, statuses)
    if (!shallow(result, next)) {
      result = next
    }
    return result
  }
}

function useWorktreeSleepingReader(
  enabled: boolean,
  {
    repos,
    repoMap,
    hiddenProjects,
    defaultHostId,
    pairedDeviceIdsByEnvironment,
    tabsByWorktree,
    worktreeIdsWithLivePty,
    browserTabsByWorktree,
    worktreeIdsWithLiveAgent,
    worktreeIdsWithStructuredChat,
    sleepingSweepExemptWorktreeIds,
    windowOwnership,
    thisWindowKey
  }: DesktopWorkspaceRowFactInputs
) {
  return useMemo(
    () =>
      enabled
        ? buildDesktopWorkspaceRowFactReader({
            repos,
            repoMap,
            hiddenProjects,
            defaultHostId,
            pairedDeviceIdsByEnvironment,
            tabsByWorktree,
            worktreeIdsWithLivePty,
            browserTabsByWorktree,
            worktreeIdsWithLiveAgent,
            worktreeIdsWithStructuredChat,
            sleepingSweepExemptWorktreeIds,
            windowOwnership,
            thisWindowKey
          }).isSleeping
        : undefined,
    [
      enabled,
      repos,
      repoMap,
      hiddenProjects,
      defaultHostId,
      pairedDeviceIdsByEnvironment,
      tabsByWorktree,
      worktreeIdsWithLivePty,
      browserTabsByWorktree,
      worktreeIdsWithLiveAgent,
      worktreeIdsWithStructuredChat,
      sleepingSweepExemptWorktreeIds,
      windowOwnership,
      thisWindowKey
    ]
  )
}

// Share visibility filtering with shortcuts so displayed order and Cmd+1–9 numbering agree.
export function useVisibleSidebarWorktrees(args: {
  filterState: SidebarWorktreeFilters['filterState']
  sortBy: SortBy
  sortedIds: string[]
  repoMap: Map<string, Repo>
  worktreeLineageById: Record<string, WorktreeLineage>
  /** Pass only focused host so unrelated settings writes cannot invalidate the full workspace scan. */
  defaultHostId: ExecutionHostId
  agentSendTargetWorktreeId: string | null
  ignoreBotListed?: boolean
  ignoreHiddenProjects?: boolean
  ignoreRelayedWslCopies?: boolean
}) {
  const {
    filterState,
    sortBy,
    sortedIds,
    repoMap,
    worktreeLineageById,
    defaultHostId,
    ignoreBotListed = false,
    ignoreHiddenProjects = false,
    ignoreRelayedWslCopies = false
  } = args
  const {
    showSleepingWorkspaces,
    filterRepoIds,
    hideDefaultBranchWorkspace,
    hideFolderRootWorkspaces,
    hideAutomationGeneratedWorkspaces,
    hideCliCreatedWorkspaces,
    hideDetachedHeadWorkspaces,
    hideWorkspacesFromOtherDevices,
    hidePoppedOutWorkspaces: rawHidePoppedOutWorkspaces,
    alwaysShowDefaultBranchWorkspace,
    visibleWorkspaceHostIds,
    workspaceHostScope
  } = filterState
  const hidePoppedOutWorkspaces = rawHidePoppedOutWorkspaces === true && canHidePoppedOut()
  const worktreesByRepo = useAppStore((s) => selectWorktreesByRepo(s))
  const botListedWorktreeIdentities = useBotHiddenWorktreeIdentities()
  const everyRelayedWslCopy = useRelayedWslCopies()
  const relayedWslCopies = ignoreRelayedWslCopies ? undefined : everyRelayedWslCopy
  const repos = useAppStoreKey('repos')
  const agentStatusEpoch = useAppStoreKey('agentStatusEpoch', (agentStatusEpoch) =>
    !showSleepingWorkspaces ? agentStatusEpoch : 0
  )
  // Opt-out lists must skip the clock so they cannot evict the sample shared by live lists.
  const agentStatusNow = showSleepingWorkspaces ? 0 : getAgentStatusEpochNow(agentStatusEpoch)
  const selectPairedDevices = useMemo(
    () => createSidebarPairedDeviceIdsSelector(hideWorkspacesFromOtherDevices),
    [hideWorkspacesFromOtherDevices]
  )
  const pairedDeviceIdsByEnvironment = useAppStoreWithHostStatuses(selectPairedDevices)
  const lineageParentIdentities = useAppStoreWithHostStatuses(selectSidebarLineageParentIdentities)

  // With sleeping workspaces shown, visibility filtering short-circuits isSleeping and never reads activity maps.
  const needsActivityMaps = !showSleepingWorkspaces
  const ownershipIndex = useWindowOwnershipIndex()
  const unusedBareStores = useAppStoreFields(UNUSED_BARE_STORE_FIELDS, (s) =>
    selectUnusedBareStores(s, ownershipIndex)
  )
  const thisWindowKey = currentWindowKey()
  const needsWindowOwnership = needsActivityMaps || hidePoppedOutWorkspaces
  const windowOwnershipForList = needsWindowOwnership ? ownershipIndex : undefined
  const thisWindowKeyForList = needsWindowOwnership ? thisWindowKey : undefined
  const tabsByWorktree = useAppStoreKey('tabsByWorktree', (tabsByWorktree) =>
    needsActivityMaps ? getVisibleWorktreeTerminalActivityTabs(tabsByWorktree) : null
  )
  const worktreeIdsWithLivePty = useAppStoreFields(['tabsByWorktree', 'ptyIdsByTabId'], (s) =>
    needsActivityMaps
      ? getWorktreeIdsWithLivePty(s.tabsByWorktree, s.ptyIdsByTabId)
      : EMPTY_WORKTREE_ID_SET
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

  // Recompute on epoch, not every hook ping; key on the epoch too since ticks can share a millisecond sample.
  const [selectLiveAgentWorktreeIds] = useState(createLiveAgentWorktreeIdsSelector)
  const worktreeIdsWithLiveAgent = useAppStore((s) =>
    showSleepingWorkspaces
      ? EMPTY_WORKTREE_ID_SET
      : selectLiveAgentWorktreeIds(s, tabsByWorktree, agentStatusNow)
  )
  const restoringWorktreeIds = useAppStoreFields(
    ['workspaceSessionReady', 'pendingReconnectWorktreeIds'],
    (s) =>
      !showSleepingWorkspaces && !s.workspaceSessionReady
        ? s.pendingReconnectWorktreeIds
        : EMPTY_WORKTREE_IDS
  )
  const sleepingSweepExemptWorktreeIds = useSleepingSweepRetention({
    enabled: !showSleepingWorkspaces,
    worktreesByRepo,
    restoringWorktreeIds,
    tabsByWorktree,
    worktreeIdsWithLivePty,
    browserTabsByWorktree,
    worktreeIdsWithLiveAgent,
    worktreeIdsWithStructuredChat
  })

  const hiddenProjects = useMemo(
    () => (ignoreHiddenProjects ? NO_HIDDEN_PROJECTS : indexHiddenProjects(repos, defaultHostId)),
    [ignoreHiddenProjects, repos, defaultHostId]
  )
  const preserveLineageParentOrder = sortBy === 'manual'
  const hiddenVmCheckouts = useSyncExternalStore(subscribeHiddenVmCheckouts, readHiddenVmCheckouts)
  const [visibleTracker] = useState(createIncrementalVisibleWorktreesTracker)
  const visibleState = useMemo(
    () =>
      visibleTracker.advance(
        worktreesByRepo,
        sortedIds,
        {
          filterRepoIds,
          showSleepingWorkspaces,
          tabsByWorktree,
          worktreeIdsWithLivePty,
          browserTabsByWorktree,
          worktreeIdsWithStructuredChat,
          worktreeIdsWithLiveAgent,
          sleepingSweepExemptWorktreeIds,
          windowOwnership: windowOwnershipForList,
          thisWindowKey: thisWindowKeyForList,
          hidePoppedOutWorkspaces,
          botListedWorktreeIdentities: ignoreBotListed ? undefined : botListedWorktreeIdentities,
          relayedWslCopies,
          unusedBareStores,
          hideDefaultBranchWorkspace,
          hideFolderRootWorkspaces,
          hideAutomationGeneratedWorkspaces,
          hideCliCreatedWorkspaces,
          hideDetachedHeadWorkspaces,
          hideWorkspacesFromOtherDevices,
          pairedDeviceIdsByEnvironment,
          alwaysShowDefaultBranchWorkspace,
          repos,
          repoMap,
          hiddenProjects,
          workspaceHostScope,
          visibleWorkspaceHostIds,
          defaultHostId,
          worktreeLineageById,
          lineageParentIdentities,
          preserveLineageParentOrder,
          // Both sorts rank by host identity (use-sort-order.ts).
          sortedByHostIdentity: true,
          forcedVisibleWorktreeIds: args.agentSendTargetWorktreeId
            ? [args.agentSendTargetWorktreeId]
            : undefined
        },
        hiddenVmCheckouts
      ),
    [
      visibleTracker,
      hiddenVmCheckouts,
      args.agentSendTargetWorktreeId,
      worktreeIdsWithLiveAgent,
      sleepingSweepExemptWorktreeIds,
      windowOwnershipForList,
      thisWindowKeyForList,
      hidePoppedOutWorkspaces,
      ignoreBotListed,
      botListedWorktreeIdentities,
      relayedWslCopies,
      unusedBareStores,
      filterRepoIds,
      showSleepingWorkspaces,
      hideDefaultBranchWorkspace,
      hideFolderRootWorkspaces,
      hideAutomationGeneratedWorkspaces,
      hideCliCreatedWorkspaces,
      hideDetachedHeadWorkspaces,
      hideWorkspacesFromOtherDevices,
      alwaysShowDefaultBranchWorkspace,
      workspaceHostScope,
      visibleWorkspaceHostIds,
      defaultHostId,
      repos,
      repoMap,
      hiddenProjects,
      tabsByWorktree,
      worktreeIdsWithLivePty,
      browserTabsByWorktree,
      sortedIds,
      preserveLineageParentOrder,
      worktreeLineageById,
      lineageParentIdentities,
      worktreesByRepo,
      pairedDeviceIdsByEnvironment,
      worktreeIdsWithStructuredChat
    ]
  )
  // Why effect: React can replay or discard render, so commit incremental state only after commit.
  useEffect(() => {
    visibleTracker.commit(visibleState)
  }, [visibleTracker, visibleState])
  // Reuse equal visibility results across epochs to avoid churning the entire row-model chain.
  const visibleWorktrees = useReusedArrayIdentity(visibleState.visibleWorktrees)
  const isWorktreeSleeping = useWorktreeSleepingReader(
    !showSleepingWorkspaces && alwaysShowDefaultBranchWorkspace === false,
    {
      repos,
      repoMap,
      hiddenProjects,
      defaultHostId,
      pairedDeviceIdsByEnvironment,
      tabsByWorktree,
      worktreeIdsWithLivePty,
      browserTabsByWorktree,
      worktreeIdsWithLiveAgent,
      worktreeIdsWithStructuredChat,
      sleepingSweepExemptWorktreeIds,
      windowOwnership: windowOwnershipForList,
      thisWindowKey: thisWindowKeyForList
    }
  )

  return {
    visibleWorktrees,
    isWorktreeSleeping,
    pairedDeviceIdsByEnvironment,
    botListedWorktreeIdentities,
    relayedWslCopies
  }
}
