import type React from 'react'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { AppState } from '@/store/types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { WindowOwnershipLookup } from '../../../../../../shared/window-ownership/window-ownership-lookup'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  EMPTY_ACTIVE_FAMILY_ROOTS,
  type LineageRowProjection
} from '../listing/lineage-row-projection'
import type { RenderRow } from '../listing/render-row'
import type { LineageToggleHandler } from '../../workspace-card/identity/worktree-lineage-toggle-handler-cache'
import type { SidebarRevealHighlight } from '../navigation/use-reveal-highlight'
import type { WorktreeDragRuntime } from '../drag/use-runtime'
import type { WorktreeDragSession } from '../drag/use-session'
import type { useFolderWorkspacePathStatusRows } from '../listing/use-folder-path-statuses'
import type { usePrimaryActiveWorktreeRow } from '../navigation/use-active-row'
import type { useWorkspaceStatusRowDrag } from '../drag/use-status-row-drag'
import type { WorktreeSidebarHeaderDrag } from '../drag/use-header-drag'
import type { WorktreeListVirtualizer } from './use-virtualizer'
import type { VirtualizedWorktreeViewportProps } from './viewport-props'
import type { WorktreeVirtualRowContext } from '../rows/virtual-row-dispatch'
import type { RepoHeaderProjectActions } from '../rows/repo-header-project-actions'

import type { ProjectHeaderHostContext } from '../rows/project-header-host-context'

type BuildArgs = {
  props: VirtualizedWorktreeViewportProps
  projectGroups: readonly ProjectGroup[]
  dragUnitsByRow: ReadonlyMap<number, { identity: string }>
  hiddenDragRanges: readonly { start: number; end: number }[]
  projection: LineageRowProjection
  activeFamilyRoots: ReadonlySet<number>
  startPageFocused: boolean
  renderRows: RenderRow[]
  firstHeaderIndex: number
  virtualization: WorktreeListVirtualizer
  measureVirtualRowElement: (element: HTMLDivElement | null) => void
  settings: AppState['settings']
  ownershipIndex: WindowOwnershipLookup
  projectActions: RepoHeaderProjectActions
  newCardStyle: boolean
  newCardStyleV2: boolean
  session: WorktreeDragSession
  runtime: WorktreeDragRuntime
  primaryActive: ReturnType<typeof usePrimaryActiveWorktreeRow>
  reveal: SidebarRevealHighlight
  statusDrag: ReturnType<typeof useWorkspaceStatusRowDrag>
  projectHeaderHostContexts: ReadonlyMap<string, ProjectHeaderHostContext>
  headerDrag: WorktreeSidebarHeaderDrag
  getCachedFolderWorkspacePathStatus: ReturnType<typeof useFolderWorkspacePathStatusRows>
  getLineageToggleHandler: (groupKey: string) => LineageToggleHandler
  toggleGroupWithScrollAnchor: (groupKey: string) => void
  onRowClickCapture: (event: React.MouseEvent<HTMLDivElement>) => void
  onRowPointerDown: (
    event: React.PointerEvent<HTMLDivElement>,
    worktree: Worktree,
    rowKey: string
  ) => void
}

export function buildWorktreeVirtualRowContext(args: BuildArgs): WorktreeVirtualRowContext {
  const { props, runtime, session, statusDrag, headerDrag, primaryActive, reveal } = args
  return {
    dragUnitsByRow: args.dragUnitsByRow,
    hiddenDragRanges: args.hiddenDragRanges,
    projection: args.projection,
    newCardStyleV2: args.newCardStyleV2,
    activeFamilyRoots: args.startPageFocused ? EMPTY_ACTIVE_FAMILY_ROOTS : args.activeFamilyRoots,
    renderRows: args.renderRows,
    firstHeaderIndex: args.firstHeaderIndex,
    activeStickyRef: args.virtualization.activeStickyRef,
    measureVirtualRowElement: args.measureVirtualRowElement,
    groupBy: props.groupBy,
    workspaceStatuses: props.workspaceStatuses,
    activeWorktreeId: props.activeWorktreeId,
    worktreeDragState: runtime.worktreeDragState,
    orderedHostIds: headerDrag.orderedHostIds,
    hostDrag: headerDrag.hostDrag,
    toggleGroupWithScrollAnchor: args.toggleGroupWithScrollAnchor,
    importedWorktreeCardActionState: props.importedWorktreeCardActionState,
    newExternalWorktreeInboxActionState: props.newExternalWorktreeInboxActionState,
    onShowImportedWorktrees: props.handleShowImportedWorktrees,
    onKeepImportedWorktreesHidden: props.handleKeepImportedWorktreesHidden,
    onOpenWorktreeVisibility: props.handleOpenWorktreeVisibility,
    onOpenSuppressExternalWorktreeInbox: props.handleOpenSuppressExternalWorktreeInbox,
    onWorkspaceStatusDragOver: statusDrag.handleWorkspaceStatusDragOver,
    onWorkspaceStatusDragLeave: statusDrag.handleWorkspaceStatusDragLeave,
    onWorkspaceStatusDrop: statusDrag.handleWorkspaceStatusDrop,
    header: {
      groupBy: props.groupBy,
      collapsedGroups: props.collapsedGroups,
      foldBesideTitle:
        !isSecondaryAppWindow() && args.settings?.experimentalUnifiedSidebar === true,
      workspaceStatuses: props.workspaceStatuses,
      projectGroups: args.projectGroups,
      highlightedRevealRowKey: reveal.highlightedRevealRowKey,
      dragOverStatus: runtime.dragOverStatus,
      pinDragOver: runtime.pinDragOver,
      headerDrag,
      projectHeaderHostContexts: args.projectHeaderHostContexts,
      getCachedFolderWorkspacePathStatus: args.getCachedFolderWorkspacePathStatus,
      toggleGroupWithScrollAnchor: args.toggleGroupWithScrollAnchor,
      toggleAllProjects: props.onToggleAllProjects,
      projectActions: args.projectActions,
      hiddenWorktrees: {
        importedState: props.importedWorktreeCardActionState,
        inboxState: props.newExternalWorktreeInboxActionState,
        onShow: props.handleShowImportedWorktrees,
        onKeepHidden: props.handleKeepImportedWorktreesHidden,
        onReview: props.handleOpenWorktreeVisibility,
        onSuppress: props.handleOpenSuppressExternalWorktreeInbox
      },
      onRenameProjectGroup: props.handleRenameProjectGroup,
      onDeleteProjectGroup: props.handleDeleteProjectGroup,
      onRefreshProjectGroup: props.handleRefreshProjectGroup,
      onCreateFolderWorkspace: props.handleCreateFolderWorkspace,
      onWorkspaceStatusDragOver: statusDrag.handleWorkspaceStatusDragOver,
      onWorkspaceStatusDragLeave: statusDrag.handleWorkspaceStatusDragLeave,
      onWorkspacePinDragOver: statusDrag.handleWorkspacePinDragOver,
      onWorkspacePinDragLeave: statusDrag.handleWorkspacePinDragLeave,
      onWorkspaceStatusDrop: statusDrag.handleWorkspaceStatusDrop
    },
    item: {
      settings: args.settings,
      defaultHostId: props.defaultHostId,
      ownershipIndex: args.ownershipIndex,
      groupBy: props.groupBy,
      multipleProjects: props.multipleProjects,
      groupKeyByRowKey: session.groupKeyByRowKey,
      agentSendTargetWorktreeId: props.agentSendTargetWorktreeId,
      worktreeDragState: runtime.worktreeDragState,
      nativeLineageDropTargetIdentity: runtime.nativeLineageDropTargetIdentity,
      activeWorktreeId: props.activeWorktreeId,
      activeWorkspaceExecutionHostId: props.activeWorkspaceExecutionHostId,
      currentWorktreeId: props.currentWorktreeId,
      startPageFocused: args.startPageFocused,
      highlightedRevealRowKey: reveal.highlightedRevealRowKey,
      selectedWorktreeIds: props.selectedWorktreeIds,
      selectedWorktrees: props.selectedWorktrees,
      getActiveSurfaceVariant: primaryActive.getActiveSurfaceVariant,
      getLineageToggleHandler: args.getLineageToggleHandler,
      onSelectionGesture: props.onSelectionGesture,
      onWorktreeCardClick: props.onWorktreeCardClick,
      onContextMenuSelect: props.onContextMenuSelect,
      onImmediateActivate: primaryActive.handleImmediateWorktreeRowActivate,
      onRowClickCapture: args.onRowClickCapture,
      onRowPointerDown: args.onRowPointerDown
    },
    folderWorkspace: {
      getActiveSurfaceVariant: primaryActive.getActiveSurfaceVariant,
      groupBy: props.groupBy,
      newCardStyle: args.newCardStyle,
      settings: args.settings,
      ownershipIndex: args.ownershipIndex,
      activeWorktreeId: props.activeWorktreeId,
      activeWorkspaceExecutionHostId: props.activeWorkspaceExecutionHostId,
      currentWorktreeId: props.currentWorktreeId,
      startPageFocused: args.startPageFocused,
      selectedWorktreeIds: props.selectedWorktreeIds,
      repoMap: props.repoMap,
      worktreeMap: props.worktreeMap,
      childrenByParentIdentity: props.childrenByParentIdentity,
      prCache: props.prCache,
      hostedReviewCache: props.hostedReviewCache,
      getCachedFolderWorkspacePathStatus: args.getCachedFolderWorkspacePathStatus,
      onSelectionGesture: props.onSelectionGesture,
      onContextMenuSelect: props.onContextMenuSelect,
      onImmediateActivate: primaryActive.handleImmediateWorktreeRowActivate,
      onRowClickCapture: args.onRowClickCapture,
      onRowPointerDown: args.onRowPointerDown,
      worktreeDragState: runtime.worktreeDragState,
      nativeLineageDropTargetIdentity: runtime.nativeLineageDropTargetIdentity
    }
  }
}
