import { selectWslHostsServing } from '../../../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import { useCallback, useMemo, useState } from 'react'
import { persistedUIValuesEqual } from '../../../../../../shared/collections/persisted-ui-equality'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store/index'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { selectSidebarLineageParentIdentities } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  getLocalExecutionHostLabel,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getHostDisplayLabelOverrides } from '../../../../../../shared/execution-host/host-setting-overrides'
import { planSidebarRows } from '../../../../../../shared/sidebar-list/sidebar-row-plan'
import { indexHiddenProjects } from '../../../../../../shared/project/catalog/hidden-projects'
import { createHostScopedRepoOf } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-index'
import { insertCollectionRowsAfterPinned } from '../../worktree-list-collections'
import { useCollectionRows } from './use-collection-rows'
import { createSidebarPRGroupReader } from '../grouping/pr-group-key'
import { useEffectiveCollapsedGroups } from './use-collapsed-groups'
import type { Row } from '../../../../../../shared/sidebar-list/row-types'
import type { SectionRowsArgs } from './sidebar-list-model'
import { getLogicalRepoOrderRankById } from '../../../../../../shared/sidebar-list/sections/project-section-order'
import { useEmptyProjectPlaceholderRepoIds } from './use-empty-project-placeholders'
import {
  deferHostSectionCollapse,
  scopeHostSectionCollapse
} from '../../../../../../shared/sidebar-list/hosts/host-section-collapse'
import { addHostSectionRows } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { mayDrawHostSections } from '../../../../../../shared/sidebar-list/hosts/host-filtering'
import {
  mergeDraggedHostSectionOrder,
  orderHostSectionOptions
} from '../../../../../../shared/sidebar-list/hosts/host-section-order'
import type { ExecutionHostRegistryEntry } from '../../../../../../shared/execution-host/execution-host-registry-entry'
import {
  type SidebarHostOption,
  buildSidebarHostOptions,
  sidebarHostSemantics,
  createSidebarHostLabelsSelector
} from '../controls/sidebar-host-options'
import {
  selectPendingWorktreeCreationKeys,
  toPendingCreationRefs
} from './pending-worktree-creation-keys'
import { selectEphemeralVmHostLifecycles } from '@/store/slices/ephemeral-vm/ephemeral-vm-lifecycle'

const getAppStoreState = (): ReturnType<typeof useAppStore.getState> => useAppStore.getState()
const EMPTY_WORKSPACE_STATUSES: SectionRowsArgs['workspaceStatuses'] = []

function createSidebarHostOptionsSelector() {
  let prev: Parameters<typeof buildSidebarHostOptions>[0] | undefined
  let result: SidebarHostOption[] = []
  return (
    state: AppState,
    statuses: RuntimeStatuses,
    repos: readonly Repo[],
    settings: AppState['settings'],
    hostLabelOverrides: Parameters<typeof buildSidebarHostOptions>[0]['hostLabelOverrides']
  ): SidebarHostOption[] => {
    const wslHostsEnabled = selectWslHostsServing(state)
    const wslHostServerFilesMissing = state.wslHostServerFiles === 'missing'
    const ephemeralVmHosts = selectEphemeralVmHostLifecycles(state)
    if (
      prev &&
      prev.repos === repos &&
      prev.sshTargetLabels === state.sshTargetLabels &&
      prev.sshConnectionStates === state.sshConnectionStates &&
      prev.settings === settings &&
      prev.runtimeStatusByEnvironmentId === statuses &&
      prev.runtimeEnvironments === state.runtimeEnvironments &&
      prev.hostLabelOverrides === hostLabelOverrides &&
      prev.wslHostStatuses === state.wslHostStatuses &&
      prev.wslHostsEnabled === wslHostsEnabled &&
      prev.wslHostServerFilesMissing === wslHostServerFilesMissing &&
      prev.ephemeralVmHosts === ephemeralVmHosts
    ) {
      return result
    }
    prev = {
      repos,
      sshTargetLabels: state.sshTargetLabels,
      sshConnectionStates: state.sshConnectionStates,
      settings,
      runtimeEnvironments: state.runtimeEnvironments,
      runtimeStatusByEnvironmentId: statuses,
      hostLabelOverrides,
      wslHostStatuses: state.wslHostStatuses,
      wslHostsEnabled,
      wslHostServerFilesMissing,
      ephemeralVmHosts
    }
    const next = buildSidebarHostOptions(prev)
    if (!persistedUIValuesEqual(result.map(sidebarHostSemantics), next.map(sidebarHostSemantics))) {
      result = next
    }
    return result
  }
}

export function useSidebarSectionRows(args: SectionRowsArgs) {
  const { repos, worktrees, repoMap, defaultHostId } = args
  const lineageParentIdentities = useAppStoreWithHostStatuses(selectSidebarLineageParentIdentities)
  const workspaceHostOrder = useAppStore((s) => s.workspaceHostOrder)
  const { setWorkspaceHostOrder } = getAppStoreState()

  // Why: manual header order is bound to state.repos; Recent/Smart derive order from the sorted worktree stream.
  const allRepoIds = useMemo(() => repos.map((r) => r.id), [repos])
  const repoOrder = useMemo(() => getLogicalRepoOrderRankById(allRepoIds), [allRepoIds])
  const placeholderRepoIds = useEmptyProjectPlaceholderRepoIds({
    groupBy: args.groupBy,
    repos,
    visibleRepos: args.visibleReposForRows,
    visibleWorktrees: worktrees,
    filterRepoIds: args.filterRepoIds,
    defaultHostId
  })

  // Why: subscribe on a flat key array (useShallow) so progress ticks don't rebuild the whole row model.
  const pendingCreationKeys = useAppStore(
    useShallow((s) => selectPendingWorktreeCreationKeys(s.pendingWorktreeCreations))
  )
  const pendingCreations = useMemo(
    () => toPendingCreationRefs(pendingCreationKeys),
    [pendingCreationKeys]
  )
  const hostLabelOverrides = useMemo(
    () => getHostDisplayLabelOverrides(args.settings),
    [args.settings]
  )
  const selectHostOptions = useMemo(() => createSidebarHostOptionsSelector(), [])
  const selectHostLabels = useMemo(() => createSidebarHostLabelsSelector(), [])
  useUiLanguageRevision()
  const hostOptions = useAppStoreWithHostStatuses((state, statuses) =>
    selectHostOptions(state, statuses, repos, args.settings, hostLabelOverrides)
  )
  const hostLabelById = selectHostLabels(hostOptions)

  const hostScopedGroups =
    args.workspaceHostScope !== 'all' || args.visibleWorkspaceHostIds !== null
  // Same-id registrations on two hosts: each row and project header needs its own host's.
  const repoOfWorktree = useMemo(() => createHostScopedRepoOf(repos, repoMap), [repos, repoMap])
  // PR cache and workspace statuses only affect grouping in their respective modes.
  const prCacheForPlan = args.groupBy === 'pr-status' ? args.prCache : null
  const workspaceStatusesForPlan =
    args.groupBy === 'workspace-status' ? args.workspaceStatuses : EMPTY_WORKSPACE_STATUSES
  const rowPlan = useMemo(
    () =>
      planSidebarRows({
        groupBy: args.groupBy,
        sortBy: args.sortBy,
        worktrees,
        repoMap,
        repos,
        repoOfWorktree,
        prGroupOf: createSidebarPRGroupReader(repoMap, prCacheForPlan),
        repoOrder,
        workspaceStatuses: workspaceStatusesForPlan,
        projectOrderBy: args.projectOrderBy,
        lineageById: args.worktreeLineageById,
        lineageParentIdentities,
        worktreeMap: args.worktreeMap,
        nestLineage: true,
        projectGroups: args.visibleProjectGroupsForRows,
        placeholderRepoIds,
        importedWorktreesByRepo: args.importedWorktreesByRepo,
        newExternalWorktreesInboxByRepo: args.newExternalWorktreesInboxByRepo,
        pendingCreations,
        projectGrouping: args.projectGrouping,
        folderWorkspaces: args.visibleFolderWorkspacesForRows,
        hostLabelById,
        defaultHostId,
        pinnedDisplayPolicy: args.pinnedDisplayPolicy,
        filterRepoIds: args.filterRepoIds,
        hiddenProjects: indexHiddenProjects(repos, defaultHostId)
      }),
    [
      args.groupBy,
      args.sortBy,
      worktrees,
      repos,
      repoMap,
      repoOfWorktree,
      prCacheForPlan,
      defaultHostId,
      repoOrder,
      workspaceStatusesForPlan,
      args.projectOrderBy,
      args.worktreeLineageById,
      lineageParentIdentities,
      args.worktreeMap,
      args.projectGrouping,
      args.visibleProjectGroupsForRows,
      args.visibleFolderWorkspacesForRows,
      placeholderRepoIds,
      args.importedWorktreesByRepo,
      args.newExternalWorktreesInboxByRepo,
      pendingCreations,
      hostLabelById,
      args.pinnedDisplayPolicy,
      args.filterRepoIds
    ]
  )
  const effectiveCollapsedGroups = useEffectiveCollapsedGroups({
    occurrencePlan: rowPlan.occurrencePlan,
    hostScopedGroups,
    collapsedGroups: args.effectiveCollapsedGroups,
    agentSendTargetWorktreeId: args.agentSendTargetWorktreeId ?? null,
    groupBy: args.groupBy,
    pinnedDisplayPolicy: args.pinnedDisplayPolicy,
    worktrees,
    visibleWorktrees: worktrees,
    filterRepoIds: args.filterRepoIds,
    repoMap,
    worktreeMap: args.worktreeMap,
    worktreeLineageById: args.worktreeLineageById,
    prCache: prCacheForPlan,
    workspaceStatuses: workspaceStatusesForPlan,
    projectGroups: args.visibleProjectGroupsForRows,
    projectGrouping: args.projectGrouping,
    folderWorkspaces: args.visibleFolderWorkspacesForRows,
    defaultHostId
  })
  // Why a boolean: host status updates rebuild hostOptions and must not re-render the plan.
  const hostSectionsMayDraw = mayDrawHostSections({
    hostOptions,
    workspaceHostScope: args.workspaceHostScope,
    visibleWorkspaceHostIds: args.visibleWorkspaceHostIds
  })
  const rowCollapsedGroups = useMemo(
    () =>
      hostScopedGroups
        ? deferHostSectionCollapse(effectiveCollapsedGroups, hostSectionsMayDraw)
        : effectiveCollapsedGroups,
    [effectiveCollapsedGroups, hostScopedGroups, hostSectionsMayDraw]
  )
  // TODO: with two hosts selected, keep collection blocks whole through addHostSectionRows.
  const collectionRows = useCollectionRows({
    worktrees,
    repoOf: repoOfWorktree,
    collapsedGroups: effectiveCollapsedGroups,
    repoOrder
  })
  const rows: Row[] = useMemo(
    () => insertCollectionRowsAfterPinned(rowPlan.render(rowCollapsedGroups), collectionRows),
    [rowPlan, rowCollapsedGroups, collectionRows]
  )
  const orderedHostOptions = useMemo(
    () => orderHostSectionOptions(hostOptions, workspaceHostOrder),
    [hostOptions, workspaceHostOrder]
  )
  const [hostDragActive, setHostDragActive] = useState(false)
  const handleReorderHostSections = useCallback(
    (orderedVisibleHostIds: ExecutionHostId[]) =>
      setWorkspaceHostOrder(
        mergeDraggedHostSectionOrder(
          orderedVisibleHostIds,
          workspaceHostOrder,
          orderedHostOptions.map((host) => host.id)
        )
      ),
    [orderedHostOptions, setWorkspaceHostOrder, workspaceHostOrder]
  )
  const sectionRows = useMemo(() => {
    const sectioned = addHostSectionRows({
      rows,
      hostOptions: orderedHostOptions,
      workspaceHostScope: args.workspaceHostScope,
      visibleWorkspaceHostIds: args.visibleWorkspaceHostIds,
      defaultHostId,
      localHostLabel: getLocalExecutionHostLabel(),
      collapsedHostKeys: effectiveCollapsedGroups,
      forceCollapseHosts: hostDragActive,
      // Why: projects/workspaces are the primary sidebar object; host sections are only an explicit host-filter view.
      preferProjectGrouping: true,
      getProjectGroupHostIds: rowPlan.getProjectGroupHostIds
    })
    return hostScopedGroups
      ? scopeHostSectionCollapse({
          rows: sectioned,
          plannedRows: rows,
          collapsedGroups: effectiveCollapsedGroups
        })
      : sectioned
  }, [
    args.visibleWorkspaceHostIds,
    args.workspaceHostScope,
    defaultHostId,
    effectiveCollapsedGroups,
    hostDragActive,
    hostScopedGroups,
    orderedHostOptions,
    rowPlan.getProjectGroupHostIds,
    rows
  ])
  const headerHostOptions: readonly ExecutionHostRegistryEntry[] = hostOptions
  return {
    occurrencePlan: rowPlan.occurrencePlan,
    hostOptions: headerHostOptions,
    effectiveCollapsedGroups,
    rows,
    sectionRows,
    allRepoIds,
    placeholderRepoIds,
    handleReorderHostSections,
    setHostDragActive
  }
}
