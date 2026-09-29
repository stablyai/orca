import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { hasMultipleVisibleProjects } from '../../../../../../shared/project/catalog/hidden-projects'
import { getProjectGroupingSettings } from '../../../../../../shared/project/grouping/project-grouping-settings'
import React, { useCallback, useEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { useShallow } from '@/store/shallow'
import {
  useAllWorktrees,
  useWorktreeMap
} from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { useProjectHostSetupProjection } from '@/store/projects/use-project-host-setup-projection'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { openHeaderCreateComposer } from '../rows/header-create-workspace-target'
import {
  getRepoExecutionHostId,
  getSettingsFocusedExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { getActiveSidebarWorkspaceId } from '../../../../../../shared/workspace/identity/workspace-scope'
import { getPinnedWorktreeDisplayPolicy } from '../../../../../../shared/sidebar-list/row-types'
import {
  getProjectGroupHeaderKey,
  isProjectSectionGroupKey
} from '../../../../../../shared/sidebar-list/sections/group-keys'
import { useMarkedSidebarRows } from './use-marked-sidebar-rows'
import { selectWorktreeListReviewCacheInputs } from './review-cache-inputs'
import type { WorktreeListProps } from './WorktreeListGate'
import { SidebarWorktreeListDialogs } from '../rows/ProjectGroupDialogs'
import { SidebarWorktreeListEmptyState } from './EmptyState'
import { useWorktreeViewportPending, WorktreeViewport } from '../viewport/WorktreeViewport'
import { selectSidebarCycleOrigin } from '../navigation/sidebar-keyboard-cycle-state'
import { markSidebarWorktreeActiveImmediately } from '../rows/option-dom'
import { EMPTY_PROJECT_GROUPS } from '../viewport/viewport-props'
import { NOOP_WORKSPACE_BOARD_DRAG_PREVIEW_CALLBACK } from '../drag/drop-commit-context'
import { useAgentSendTargetWorktreeId } from './use-agent-send-target'
import { useProjectGroupDialogs } from '../rows/use-project-group-dialogs'
import { useSidebarRevealRequests } from '../navigation/use-reveal-requests'
import { useSidebarWorktreeFilters } from './use-filters'
import { useSidebarWorktreeSelection } from '../navigation/use-selection'
import { useWindowSidebarListModel } from './use-window-list-model'
import { useMainSidebarListModel } from './use-main-list-model'
import { useCurrentWindowProjectScope } from '@/lib/workspace/ownership/window-ownership-client'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import { useWorktreeStatusMutations } from '../drag/use-status-mutations'
import { useWorkspaceTagCommands } from '../../workspace-tags/use-workspace-tag-commands'
import { TagRenameDialogHost } from '../../workspace-tags/TagRenameDialogHost'
import { shouldFiltersHideAllRows } from './sidebar-empty-state-gate'
import { useWorkspaceBoardStatuses } from '../../workspace-status/presentation/use-workspace-board-statuses'
import { ProjectsCollapseAllButton } from '../controls/ProjectsCollapseAllButton'
import { useProjectsCollapseShortcut } from '../controls/use-projects-collapse-shortcut'
import { useProjectsCollapseAllAnnouncement } from '../controls/use-projects-collapse-all-announcement'
import { useToggleAllProjects } from './use-toggle-all-projects'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces
} from '@/store/workspaces/catalog/workspace-record-fields'

type ListProps = WorktreeListProps & {
  /** null while unmounted, then whether rows are waiting for the viewport. */
  onViewportPendingChange?: (pending: boolean | null) => void
  onRevealReady?: () => void
}

const ignoreViewportPending = (): void => {}

const getAppStoreState = (): ReturnType<typeof useAppStore.getState> => useAppStore.getState()

const handleOpenRepoSettings = (projectId: string, sectionId?: string): void => {
  const state = getAppStoreState()
  state.openSettingsTarget({ pane: 'repo', repoId: projectId, ...(sectionId ? { sectionId } : {}) })
  state.openSettingsPage()
}
const handleOpenWorktreeVisibility = (repo: Repo): void => {
  getAppStoreState().openModal('worktree-visibility', {
    repoId: repo.id,
    hostId: getRepoExecutionHostId(repo)
  })
}
const handleRemoveProject = (repo: Repo): void => {
  getAppStoreState().openModal('confirm-remove-folder', {
    repoId: repo.id,
    displayName: repo.displayName,
    hostId: getRepoExecutionHostId(repo)
  })
}
const handleCreateFolderWorkspace = (projectGroup: ProjectGroup): void => {
  if (projectGroup.parentPath) {
    getAppStoreState().openModal('new-workspace-composer', {
      initialProjectGroupId: projectGroup.id,
      telemetrySource: 'sidebar'
    })
  }
}

// Desktop windows consume main’s sidebar inputs; paired web clients derive their own view.
const useSidebarListModel =
  ORCA_SIDEBAR_INPUTS_IS_MAIN && !isPairedWebClientWindow()
    ? useMainSidebarListModel
    : useWindowSidebarListModel

const WorktreeList = React.memo(function WorktreeList({
  visible,
  scrollOffsetRef,
  scrollAnchorRef,
  workspaceBoardOpen = false,
  onWorktreeCardClick,
  onWorkspaceBoardDragPreviewStart = NOOP_WORKSPACE_BOARD_DRAG_PREVIEW_CALLBACK,
  onWorkspaceBoardDragPreviewCommit = NOOP_WORKSPACE_BOARD_DRAG_PREVIEW_CALLBACK,
  onWorkspaceBoardDragPreviewCancel = NOOP_WORKSPACE_BOARD_DRAG_PREVIEW_CALLBACK,
  projectsCollapseTarget,
  onRevealReady,
  onViewportPendingChange = ignoreViewportPending
}: ListProps) {
  const allWorktrees = useAllWorktrees()
  const repoMap = useRepoMap()
  const worktreeMap = useWorktreeMap()
  const repos = useAppStoreKey('repos')
  const worktreeLineageById = useAppStoreKey('worktreeLineageById')
  const childrenByParentIdentity = useAppStoreWithHostStatuses(
    selectSidebarChildrenByParentIdentity
  )
  const detectedWorktreesByRepo = useAppStore((s) => selectDetectedWorktreesByRepo(s))
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const activeWorkspaceExecutionHostId = useAppStoreKey('activeWorkspaceExecutionHostId')
  const activeWorkspaceKey = useAppStoreKey('activeWorkspaceKey')
  const currentSidebarWorktreeId = getActiveSidebarWorkspaceId(activeWorkspaceKey, activeWorktreeId)
  const groupBy = useAppStoreKey('groupBy')
  const boardStatuses = useWorkspaceBoardStatuses()
  const sortBy = useAppStoreKey('sortBy')
  const projectOrderBy = useAppStoreKey('projectOrderBy')
  const tagOrderBy = useAppStoreKey('tagOrderBy')
  const manualTagOrder = useAppStoreKey('manualTagOrder')
  const {
    clearPendingRevealWorktreeId,
    clearPendingRevealSidebarRow,
    toggleCollapsedGroup: toggleGroup
  } = getAppStoreState()
  const pendingRevealWorktree = useAppStoreKey('pendingRevealWorktree')
  const pendingRevealSidebarRow = useAppStoreKey('pendingRevealSidebarRow')
  const collapsedGroups = useAppStoreKey('collapsedGroups')
  const projectGroups = useAppStoreKey('projectGroups') ?? EMPTY_PROJECT_GROUPS
  const folderWorkspaces = useAppStore((s) => selectFolderWorkspaces(s))
  const settings = useAppStoreKey('settings')
  const cardProps = useAppStoreKey('worktreeCardProperties')
  const { prCache, hostedReviewCache } = useAppStore(
    useShallow((s) => selectWorktreeListReviewCacheInputs(s, groupBy, cardProps))
  )
  const pinnedDisplayPolicy = getPinnedWorktreeDisplayPolicy(settings)
  const defaultHostId = getSettingsFocusedExecutionHostId(settings)
  const projectHostSetupProjection = useProjectHostSetupProjection()
  const groupingSettings = getProjectGroupingSettings(settings)
  const projectGrouping = useMemo(
    () => ({
      projects: projectHostSetupProjection.projects,
      projectHostSetups: projectHostSetupProjection.setups,
      groupingSettings
    }),
    [projectHostSetupProjection, groupingSettings]
  )

  const agentSendTargetWorktreeId = useAgentSendTargetWorktreeId()
  const projectWindowScope = useCurrentWindowProjectScope()
  const { filterState, hasFilters, clearFilters, revealWorkspaceFilters } =
    useSidebarWorktreeFilters()
  const tagOrder = useMemo(
    () => ({ by: tagOrderBy, manual: manualTagOrder }),
    [manualTagOrder, tagOrderBy]
  )
  const { visibleWorktrees, visibleScope, externalWorktreeCards, rowModel } = useSidebarListModel({
    filterState,
    sortBy,
    groupBy,
    projectOrderBy,
    tagOrder,
    pinnedDisplayPolicy,
    defaultHostId,
    workspaceStatuses: boardStatuses,
    settings,
    collapsedGroups,
    repos,
    repoMap,
    allWorktrees,
    worktreeMap,
    worktreeLineageById,
    projectGroups,
    folderWorkspaces,
    projectGrouping,
    detectedWorktreesByRepo,
    prCache,
    agentSendTargetWorktreeId,
    projectWindowScope
  })
  const visibleProjectRepoIdsBySection = useMemo(
    () => new Map(rowModel.occurrencePlan.sections.map(({ key, group }) => [key, group.repoIds])),
    [rowModel.occurrencePlan]
  )
  const effectiveCollapsedGroups = rowModel.effectiveCollapsedGroups
  const { markedSectionRows, projectCollapseKeys } = useMarkedSidebarRows(rowModel, {
    visibleWorktrees,
    groupBy,
    repoMap,
    repos,
    hasFilters,
    hidePoppedOut: filterState.hidePoppedOutWorkspaces,
    projectWindowScope
  })
  const projectSectionCount = useMemo(
    () =>
      new Set([
        ...rowModel.occurrencePlan.sections.map(({ key }) => key).filter(isProjectSectionGroupKey),
        ...visibleScope.visibleProjectGroupsForRows.map(({ id }) => getProjectGroupHeaderKey(id))
      ]).size,
    [rowModel.occurrencePlan, visibleScope.visibleProjectGroupsForRows]
  )
  const { allProjectsCollapsed, handleToggleAllProjects, recordSectionToggleScrollAnchorRef } =
    useToggleAllProjects(projectCollapseKeys, effectiveCollapsedGroups)
  // Full-page Tasks/Activity views have no selected worktree card; the shortcut starts from the same one.
  const activeCardWorktreeId = useAppStore(selectSidebarCycleOrigin)
  const selection = useSidebarWorktreeSelection({
    sectionRows: markedSectionRows,
    pinnedDisplayPolicy,
    active: { worktreeId: activeCardWorktreeId, hostId: activeWorkspaceExecutionHostId }
  })
  const tagCommands = useWorkspaceTagCommands()
  const statusMutations = useWorktreeStatusMutations({ workspaceStatuses: boardStatuses, sortBy })
  const projectGroupDialogs = useProjectGroupDialogs({ repos, repoMap, projectGroups })

  useSidebarRevealRequests({
    groupBy,
    sectionRows: markedSectionRows,
    visibleWorktrees,
    visibleFolderWorkspaces: visibleScope.visibleFolderWorkspacesForRows,
    currentSidebarWorktreeId,
    currentSidebarExecutionHostId: activeWorkspaceExecutionHostId,
    worktreeMap,
    worktrees: allWorktrees,
    folderWorkspaces,
    hasFilters,
    revealWorkspaceFilters
  })

  // Only a committed list has installed its reveal listener, including after Retry.
  useEffect(() => onRevealReady?.(), [onRevealReady])

  const filtersHideAllRows = shouldFiltersHideAllRows({
    hasFilters,
    visibleWorktreeCount: visibleWorktrees.length,
    visibleFolderWorkspaceCount: visibleScope.visibleFolderWorkspacesForRows.length,
    placeholderRepoCount: rowModel.placeholderRepoIds.size,
    importedWorktreeCardCount: externalWorktreeCards.importedWorktreesByRepo.size
  })
  useProjectsCollapseShortcut(
    projectCollapseKeys.length > 0 && !filtersHideAllRows,
    handleToggleAllProjects
  )
  const announceProjectCollapse = useProjectsCollapseAllAnnouncement(
    Boolean(projectsCollapseTarget) &&
      groupBy === 'repo' &&
      projectSectionCount > 1 &&
      !filtersHideAllRows
  )
  const handleToggleGroup = useCallback(
    (groupKey: string) => {
      toggleGroup(groupKey)
      announceProjectCollapse(groupKey)
    },
    [announceProjectCollapse, toggleGroup]
  )
  // Clear Filters must outrank empty project headers when filtering hides every workspace.
  const showEmptyState =
    projectWindowScope?.kind === 'pending' || markedSectionRows.length === 0 || filtersHideAllRows
  const viewportContentRef = useWorktreeViewportPending(showEmptyState, onViewportPendingChange)
  if (showEmptyState) {
    return (
      <SidebarWorktreeListEmptyState
        hasFilters={hasFilters}
        onClearFilters={clearFilters}
        projectWindowScope={projectWindowScope}
      />
    )
  }

  return (
    <>
      {projectsCollapseTarget && projectCollapseKeys.length > 0
        ? createPortal(
            <ProjectsCollapseAllButton
              allCollapsed={allProjectsCollapsed}
              onToggle={handleToggleAllProjects}
            />,
            projectsCollapseTarget
          )
        : null}
      <TagRenameDialogHost />
      <SidebarWorktreeListDialogs
        dialogs={projectGroupDialogs}
        repos={repos}
        settings={settings}
        suppressExternalWorktreeInboxRepoId={
          externalWorktreeCards.suppressExternalWorktreeInboxRepoId
        }
        setSuppressExternalWorktreeInboxRepoId={
          externalWorktreeCards.setSuppressExternalWorktreeInboxRepoId
        }
        newExternalWorktreeInboxActionState={
          externalWorktreeCards.newExternalWorktreeInboxActionState
        }
        onConfirmSuppressExternalWorktreeInbox={() => {
          void externalWorktreeCards.handleConfirmSuppressExternalWorktreeInbox()
        }}
        onOpenWorktreeVisibility={handleOpenWorktreeVisibility}
      />
      <WorktreeViewport
        viewportContentRef={viewportContentRef}
        visible={visible}
        settings={settings}
        // Wake moves status headers; preserve viewport identity across those changes.
        key={`group:${groupBy}:host:${filterState.visibleWorkspaceHostIds?.join(',') ?? 'all'}:lineage`}
        rows={markedSectionRows}
        hostOptions={rowModel.hostOptions}
        occurrencePlan={rowModel.occurrencePlan}
        visibleProjectRepoIdsBySection={visibleProjectRepoIdsBySection}
        activeWorktreeId={activeCardWorktreeId}
        activeWorkspaceExecutionHostId={activeWorkspaceExecutionHostId}
        currentWorktreeId={currentSidebarWorktreeId}
        groupBy={groupBy}
        pinnedDisplayPolicy={pinnedDisplayPolicy}
        projectOrderBy={projectOrderBy}
        tagOrder={tagOrder}
        toggleGroup={handleToggleGroup}
        onToggleAllProjects={projectCollapseKeys.length > 0 ? handleToggleAllProjects : undefined}
        recordSectionToggleScrollAnchorRef={recordSectionToggleScrollAnchorRef}
        collapsedGroups={effectiveCollapsedGroups}
        handleCreateForRepo={openHeaderCreateComposer}
        handleOpenRepoSettings={handleOpenRepoSettings}
        handleOpenWorktreeVisibility={handleOpenWorktreeVisibility}
        handleShowImportedWorktrees={externalWorktreeCards.handleShowImportedWorktrees}
        handleKeepImportedWorktreesHidden={externalWorktreeCards.handleKeepImportedWorktreesHidden}
        importedWorktreeCardActionState={externalWorktreeCards.importedWorktreeCardActionState}
        handleOpenSuppressExternalWorktreeInbox={
          externalWorktreeCards.handleOpenSuppressExternalWorktreeInbox
        }
        newExternalWorktreeInboxActionState={
          externalWorktreeCards.newExternalWorktreeInboxActionState
        }
        handleRemoveProject={handleRemoveProject}
        handleCreateGroupFromRepo={projectGroupDialogs.handleCreateGroupFromRepo}
        handleMoveProjectToGroup={projectGroupDialogs.handleMoveProjectToGroup}
        handleRemoveProjectFromGroup={projectGroupDialogs.handleRemoveProjectFromGroup}
        handleRenameProjectGroup={projectGroupDialogs.handleRenameProjectGroup}
        handleDeleteProjectGroup={projectGroupDialogs.handleDeleteProjectGroup}
        handleRefreshProjectGroup={projectGroupDialogs.handleRefreshProjectGroup}
        handleCreateFolderWorkspace={handleCreateFolderWorkspace}
        pendingRevealWorktree={pendingRevealWorktree}
        pendingRevealSidebarRow={pendingRevealSidebarRow}
        clearPendingRevealWorktreeId={clearPendingRevealWorktreeId}
        clearPendingRevealSidebarRow={clearPendingRevealSidebarRow}
        agentSendTargetWorktreeId={agentSendTargetWorktreeId}
        worktrees={visibleWorktrees}
        folderWorkspaces={folderWorkspaces}
        selectedWorktreeIds={selection.selectedWorktreeIds}
        selectedWorktrees={selection.selectedWorktrees}
        focusedWorktree={selection.focusedWorktree}
        focusedWorkspaceExecutionHostId={selection.focusedWorkspaceExecutionHostId}
        onKeyboardSelect={selection.selectWorktree}
        onSelectionGesture={selection.updateSelectionForGesture}
        onImmediateWorktreeActivate={markSidebarWorktreeActiveImmediately}
        onContextMenuSelect={selection.selectForContextMenu}
        repoMap={repoMap}
        multipleProjects={hasMultipleVisibleProjects(repos)}
        defaultHostId={defaultHostId}
        worktreeMap={worktreeMap}
        worktreeLineageById={worktreeLineageById}
        childrenByParentIdentity={childrenByParentIdentity}
        allRepoIds={rowModel.allRepoIds}
        onReorderHostSections={rowModel.handleReorderHostSections}
        onHostDragActiveChange={rowModel.setHostDragActive}
        prCache={prCache}
        hostedReviewCache={hostedReviewCache}
        workspaceStatuses={boardStatuses}
        projectGrouping={projectGrouping}
        projectGroups={projectGroups}
        visibleProjectGroups={visibleScope.visibleProjectGroupsForRows}
        onMoveWorktreeToStatus={statusMutations.moveWorktreeToStatus}
        onMoveWorktreesToStatus={statusMutations.moveWorktreesToStatus}
        onMoveWorktreesToStatusAtIndex={statusMutations.moveWorktreesToStatusAtIndex}
        onPinWorktree={statusMutations.pinWorktree}
        onPinWorktrees={statusMutations.pinWorktrees}
        onTagWorktrees={tagCommands.addTagToIdentities}
        onDropWorktreesOnWorkspaceBoard={statusMutations.dropWorktreesOnWorkspaceBoard}
        workspaceBoardOpen={workspaceBoardOpen}
        onWorktreeCardClick={onWorktreeCardClick}
        // Why: a tag-mode drag means "tag this"; auto-opening the status board competes with the tag sections.
        onWorkspaceBoardDragPreviewStart={
          groupBy === 'tag'
            ? NOOP_WORKSPACE_BOARD_DRAG_PREVIEW_CALLBACK
            : onWorkspaceBoardDragPreviewStart
        }
        onWorkspaceBoardDragPreviewCommit={onWorkspaceBoardDragPreviewCommit}
        onWorkspaceBoardDragPreviewCancel={onWorkspaceBoardDragPreviewCancel}
        shouldShowWorkspaceBoardDropIndicator={
          statusMutations.shouldShowWorkspaceBoardDropIndicator
        }
        onReorderWorktrees={statusMutations.reorderWorktrees}
        scrollOffsetRef={scrollOffsetRef}
        scrollAnchorRef={scrollAnchorRef}
      />
    </>
  )
})

export default WorktreeList
