import { useCallback, useMemo, useState } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStore } from '@/store/index'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { selectSidebarLineageParentIdentities } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import {
  getLocalExecutionHostLabel,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getHostDisplayLabelOverrides } from '../../../../../../shared/execution-host/host-setting-overrides'
import { planSidebarRows } from '../../../../../../shared/sidebar-list/sidebar-row-plan'
import {
  indexHiddenProjects,
  NO_HIDDEN_PROJECTS
} from '../../../../../../shared/project/catalog/hidden-projects'
import { createHostScopedRepoOf } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-index'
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
import { createSidebarHostLabelsSelector } from '../controls/sidebar-host-options'
import {
  selectPendingWorktreeCreationKeys,
  toPendingCreationRefs
} from './pending-worktree-creation-keys'
import {
  createRelayedWslDirectCopiesSelector,
  createSidebarHostOptionsSelector,
  useRelayedWslDirectCopies
} from './use-relayed-wsl-direct-copies'

const getAppStoreState = (): ReturnType<typeof useAppStore.getState> => useAppStore.getState()
const EMPTY_WORKSPACE_STATUSES: SectionRowsArgs['workspaceStatuses'] = []

export function useSidebarSectionRows(args: SectionRowsArgs) {
  const { repos, worktrees, repoMap, defaultHostId } = args
  const lineageParentIdentities = useAppStoreWithHostStatuses(selectSidebarLineageParentIdentities)
  const workspaceHostOrder = useAppStoreKey('workspaceHostOrder')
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
  const pendingCreationKeys = useAppStoreFields(
    ['pendingWorktreeCreations'],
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
  const selectDirectCopies = useMemo(() => createRelayedWslDirectCopiesSelector(), [])
  const { relayedWslSnapshot, directCopies } = useRelayedWslDirectCopies(selectDirectCopies)
  useUiLanguageRevision()
  const hostOptions = useAppStoreWithHostStatuses((state, statuses) =>
    selectHostOptions(state, statuses, repos, args.settings, hostLabelOverrides, relayedWslSnapshot)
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
        hiddenProjects: args.ignoreHiddenProjects
          ? NO_HIDDEN_PROJECTS
          : indexHiddenProjects(repos, defaultHostId),
        relayedWslDirectCopies: directCopies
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
      args.filterRepoIds,
      args.ignoreHiddenProjects,
      directCopies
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
  const rows: Row[] = useMemo(
    () => rowPlan.render(rowCollapsedGroups),
    [rowPlan, rowCollapsedGroups]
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
