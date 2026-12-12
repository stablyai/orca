import { useRuntimeProjectViewport } from '@/hooks/ipc-events/workspace-catalog/runtime-project-viewport'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import React, { useCallback, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { createProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import { selectSidebarLineageParentIdentities } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { useProjectHeaderHostContexts } from './use-project-header-host-contexts'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { WorktreeListScrollToTopButton } from './WorktreeListScrollToTopButton'
import { renderWorktreeSidebarDropIndicators } from './drop-indicators'
import { useWorktreeListScrollToTop } from './use-scroll-to-top'
import { getActiveDescendantOptionId } from '../navigation/active-descendant-option'
import { useDraggedSubtreeRanges, useLineageRowProjection } from '../listing/lineage-row-projection'
import { useFolderWorkspacePathStatusRows } from '../listing/use-folder-path-statuses'
import { useGroupToggleWithScrollAnchor } from './use-group-toggle'
import { usePendingSidebarReveal } from '../navigation/use-pending-reveal'
import { usePrimaryActiveWorktreeRow } from '../navigation/use-active-row'
import { useSidebarRevealHighlight } from '../navigation/use-reveal-highlight'
import { useVirtualRowMeasurementSync } from './use-row-measurement'
import { useVisiblePrRefreshReporting } from './use-visible-review-refresh'
import { useWorkspaceStatusRowDrag } from '../drag/use-status-row-drag'
import { useWorktreeDragRuntime } from '../drag/use-runtime'
import { useWorktreeDragSession } from '../drag/use-session'
import { useWorktreeDocumentDrop } from '../drag/use-document-drop'
import { useWorktreeLineageDropCommit } from '../drag/use-lineage-drop-commit'
import { withKeyboardPreview } from '../navigation/use-keyboard'
import { useWorktreeViewportKeyboardNavigation } from './use-keyboard-navigation'
import { useWorktreeRowGeometry } from './use-row-geometry'
import { useWorktreeListVirtualizer } from './use-virtualizer'
import { useWorktreeNativeDrag } from '../drag/use-native-drag'
import { useWorktreePointerDrag } from '../drag/use-pointer-drag'
import { useWorktreeSidebarHeaderDrag } from '../drag/use-header-drag'
import { useWorktreeSidebarScrollSuppression } from './use-scroll-suppression'
import { EMPTY_PROJECT_GROUPS, type VirtualizedWorktreeViewportProps } from './viewport-props'
import { useWorktreeDropCommitContext } from '../drag/use-drop-commit-context'
import { buildWorktreeVirtualRowContext } from './virtual-row-context'
import type { RepoHeaderProjectActions } from '../rows/repo-header-project-actions'
import { getRepoOwnerWorktreeVisibilityDefaults } from '../../../../store/slices/worktrees/listing/worktree-visibility-defaults-by-host'
import { renderWorktreeVirtualRows } from '../rows/virtual-row-dispatch'
import { getProjectGroupColors } from './project-group-colors'
import { ProjectGroupBackgrounds } from './ProjectGroupBackgrounds'
import { selectDrawnWorktreeCardStyle } from '@/store/appearance/worktree-card-style'

const EMPTY_HOST_OPTIONS: NonNullable<VirtualizedWorktreeViewportProps['hostOptions']> = []

const WORKTREE_SIDEBAR_SCROLL_STYLE: React.CSSProperties = {
  // Why: TanStack Virtual owns scroll correction; native overflow anchoring fights it and causes jumps.
  overflowAnchor: 'none'
}

const EMPTY_DRAG_UNITS_BY_ROW: ReadonlyMap<number, { identity: string }> = new Map()

export const VirtualizedWorktreeViewport = React.memo(function VirtualizedWorktreeViewport(
  props: VirtualizedWorktreeViewportProps
) {
  const t = useTranslate()
  useUiLanguageRevision()
  const {
    rows,
    groupBy,
    pinnedDisplayPolicy,
    activeWorktreeId,
    collapsedGroups,
    toggleGroup,
    repoMap,
    worktreeMap,
    worktreeLineageById,
    workspaceStatuses,
    projectGroups = EMPTY_PROJECT_GROUPS,
    scrollOffsetRef,
    scrollAnchorRef
  } = props
  const scrollRef = useRef<HTMLDivElement>(null)
  // Why: callback-ref only mutates scrollRef; state re-runs the scroll-to-top listener attach.
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const settings = useAppStore((s) => s.settings)
  const worktreeVisibilityDefaultsByHost = useAppStore((s) => s.worktreeVisibilityDefaultsByHost)
  const lineageParentIdentities = useAppStoreWithHostStatuses(selectSidebarLineageParentIdentities)
  const projectHeaderHostContexts = useProjectHeaderHostContexts({
    rows,
    visibleProjectRepoIdsBySection: props.visibleProjectRepoIdsBySection,
    hosts: props.hostOptions ?? EMPTY_HOST_OPTIONS,
    repoMap,
    projectGrouping: props.projectGrouping
  })
  const cardStyle = useAppStore(selectDrawnWorktreeCardStyle)
  const newCardStyle = cardStyle !== 'classic'
  const newCardStyleV2 = cardStyle === 'v2'
  // Why stable: a new object re-renders every project header's menu tree on each workspace switch.
  const projectActions = useMemo<RepoHeaderProjectActions>(
    () => ({
      getWorktreeVisibilityDefaults: (repo) =>
        getRepoOwnerWorktreeVisibilityDefaults(repo, settings, worktreeVisibilityDefaultsByHost),
      onOpenRepoSettings: props.handleOpenRepoSettings,
      onOpenWorktreeVisibility: props.handleOpenWorktreeVisibility,
      onCreateGroupFromRepo: props.handleCreateGroupFromRepo,
      onMoveProjectToGroup: props.handleMoveProjectToGroup,
      onRemoveProjectFromGroup: props.handleRemoveProjectFromGroup,
      onRemoveProject: props.handleRemoveProject,
      onCreateForRepo: props.handleCreateForRepo
    }),
    [
      settings,
      worktreeVisibilityDefaultsByHost,
      props.handleOpenRepoSettings,
      props.handleOpenWorktreeVisibility,
      props.handleCreateGroupFromRepo,
      props.handleMoveProjectToGroup,
      props.handleRemoveProjectFromGroup,
      props.handleRemoveProject,
      props.handleCreateForRepo
    ]
  )

  const reveal = useSidebarRevealHighlight()
  const scrollSuppression = useWorktreeSidebarScrollSuppression(scrollRef)
  const { markDirectScrollInput } = scrollSuppression
  const programmaticScrollMarks = useMemo(() => createProgrammaticScrollMarks(), [])

  const keyboardNav = useWorktreeViewportKeyboardNavigation({
    props,
    scrollRef,
    markDirectScrollInput
  })

  const rowProps = useMemo(
    () => withKeyboardPreview(props, keyboardNav.keyboardPreview),
    [keyboardNav.keyboardPreview, props]
  )

  const renderRows = rows
  const groupColors = useMemo(() => getProjectGroupColors(rows, groupBy), [rows, groupBy])
  const { projection, activeFamilyRoots, firstHeaderIndex } = useLineageRowProjection({
    ...rowProps,
    newCardStyle,
    newCardStyleV2
  })

  const headerDrag = useWorktreeSidebarHeaderDrag({
    rows,
    renderRows,
    firstHeaderIndex,
    allRepoIds: props.allRepoIds,
    repoMap,
    projectGroups,
    groupBy,
    projectOrderBy: props.projectOrderBy,
    scrollRef,
    onReorderHostSections: props.onReorderHostSections,
    onHostDragActiveChange: props.onHostDragActiveChange,
    onScrollIntent: markDirectScrollInput
  })

  const virtualization = useWorktreeListVirtualizer({
    renderRows,
    projection,
    firstHeaderIndex,
    scrollRef,
    scrollOffsetRef,
    programmaticScrollMarks
  })
  const rowGeometry = useWorktreeRowGeometry({ rows, projection, virtualization, scrollRef })

  const session = useWorktreeDragSession({ rows, scrollRef, geometry: rowGeometry })
  const lineageDrop = useWorktreeLineageDropCommit({
    repoMap,
    worktreeMap,
    worktreeLineageById,
    getWorktreeDragGroups: session.getWorktreeDragGroups,
    keepsParent: rowGeometry.keepsParent,
    captureParentRetention: rowGeometry.captureParentRetention
  })
  const runtime = useWorktreeDragRuntime({
    worktreeDragSessionRef: session.worktreeDragSessionRef,
    statusDropAnchorsRef: session.statusDropAnchorsRef,
    onWorkspaceBoardDragPreviewCancel: props.onWorkspaceBoardDragPreviewCancel
  })

  const primaryActive = usePrimaryActiveWorktreeRow({
    rows,
    activeWorktreeId,
    activeWorkspaceExecutionHostId: props.activeWorkspaceExecutionHostId,
    pinnedDisplayPolicy,
    onImmediateWorktreeActivate: props.onImmediateWorktreeActivate
  })

  const getCachedFolderWorkspacePathStatus = useFolderWorkspacePathStatusRows({
    allRepoIds: props.allRepoIds,
    repoMap,
    projectGroups,
    folderWorkspaces: props.folderWorkspaces
  })

  const { showScrollToTop, scrollToTop } = useWorktreeListScrollToTop({
    scrollElement,
    onUserScrollIntent: markDirectScrollInput
  })

  usePendingSidebarReveal({
    occurrencePlan: props.occurrencePlan,
    pendingRevealWorktree: props.pendingRevealWorktree,
    pendingRevealSidebarRow: props.pendingRevealSidebarRow,
    clearPendingRevealWorktreeId: props.clearPendingRevealWorktreeId,
    clearPendingRevealSidebarRow: props.clearPendingRevealSidebarRow,
    agentSendTargetWorktreeId: props.agentSendTargetWorktreeId,
    renderRows,
    virtualizer: virtualization.virtualizer,
    scrollRef,
    worktrees: props.worktrees,
    folderWorkspaces: props.folderWorkspaces,
    repoMap,
    worktreeMap,
    worktreeLineageById,
    lineageParentIdentities,
    collapsedGroups,
    toggleGroup,
    groupBy,
    pinnedDisplayPolicy,
    defaultHostId: props.defaultHostId,
    prCache: props.prCache,
    workspaceStatuses,
    settings,
    projectGroups: props.visibleProjectGroups ?? projectGroups,
    projectGrouping: props.projectGrouping,
    flashRevealedRow: reveal.flashRevealedRow,
    markRevealScroll: scrollSuppression.markRevealScroll,
    schedulePendingRevealFrame: reveal.schedulePendingRevealFrame,
    cancelPendingRevealFrames: reveal.cancelPendingRevealFrames
  })

  const { virtualItems, measureVirtualRowElement } = useVirtualRowMeasurementSync({
    renderRows,
    virtualization,
    scrollRef,
    scrollOffsetRef,
    scrollAnchorRef,
    shouldSkipScrollAnchorRestore: scrollSuppression.shouldSkipScrollAnchorRestore
  })

  useRuntimeProjectViewport(
    renderRows,
    virtualization.virtualizer.range,
    virtualization.activeStickyRef.current.groupIndex
  )

  const { toggleGroupWithScrollAnchor, getLineageToggleHandler } = useGroupToggleWithScrollAnchor({
    scrollRef,
    toggleGroup
  })

  const dropCtx = useWorktreeDropCommitContext({
    scrollRef,
    workspaceStatuses,
    session,
    lineageDrop,
    runtime,
    onMoveWorktreesToStatus: props.onMoveWorktreesToStatus,
    onMoveWorktreesToStatusAtIndex: props.onMoveWorktreesToStatusAtIndex,
    onReorderWorktrees: props.onReorderWorktrees,
    onPinWorktrees: props.onPinWorktrees
  })

  const { handleWorktreeRowPointerDown, handleWorktreeRowClickCapture } = useWorktreePointerDrag({
    ctx: dropCtx,
    session,
    runtime,
    scrollRef,
    markScrollMovement: scrollSuppression.cancelRevealScroll,
    selectedWorktreeIds: props.selectedWorktreeIds,
    selectedWorktrees: props.selectedWorktrees,
    workspaceBoardOpen: props.workspaceBoardOpen,
    onWorkspaceBoardDragPreviewStart: props.onWorkspaceBoardDragPreviewStart,
    onWorkspaceBoardDragPreviewCommit: props.onWorkspaceBoardDragPreviewCommit,
    onDropWorktreesOnWorkspaceBoard: props.onDropWorktreesOnWorkspaceBoard,
    shouldShowWorkspaceBoardDropIndicator: props.shouldShowWorkspaceBoardDropIndicator
  })
  const nativeDrag = useWorktreeNativeDrag({
    ctx: dropCtx,
    session,
    runtime,
    scrollRef,
    markScrollMovement: scrollSuppression.cancelRevealScroll
  })
  useWorktreeDocumentDrop({
    ctx: dropCtx,
    worktreeDragSessionRef: session.worktreeDragSessionRef
  })
  const statusDrag = useWorkspaceStatusRowDrag({
    ctx: dropCtx,
    session,
    runtime,
    scrollRef,
    rows,
    groupBy,
    onMoveWorktreeToStatus: props.onMoveWorktreeToStatus,
    onPinWorktree: props.onPinWorktree
  })

  useVisiblePrRefreshReporting({
    currentWorktreeId: props.currentWorktreeId,
    worktreeMap,
    groupBy,
    newCardStyle,
    newCardStyleV2,
    renderRows,
    virtualItems,
    scrollRef
  })

  // Keep the ref callback stable so React cannot invoke null teardown mid-drag on ordinary renders.
  const { cancelPendingRevealFrames, clearRevealHighlightFrame, clearRevealHighlightTimeout } =
    reveal
  const { clearWorktreeDrag } = runtime
  const setScrollRootRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (node === null && scrollRef.current !== null) {
        // Why: drag previews, autoscroll frames, and reveal snapshots are tied to the scroll root; clear them before it unmounts.
        cancelPendingRevealFrames()
        clearRevealHighlightFrame()
        clearRevealHighlightTimeout()
        clearWorktreeDrag()
      }
      scrollRef.current = node
      setScrollElement(node)
    },
    [
      cancelPendingRevealFrames,
      clearRevealHighlightFrame,
      clearRevealHighlightTimeout,
      clearWorktreeDrag
    ]
  )
  const handleScrollPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const scrollbarWidth = event.currentTarget.offsetWidth - event.currentTarget.clientWidth
      if (scrollbarWidth <= 0) {
        return
      }
      const rect = event.currentTarget.getBoundingClientRect()
      if (event.clientX >= rect.right - scrollbarWidth) {
        markDirectScrollInput()
      }
    },
    [markDirectScrollInput]
  )

  const draggingWorktreeId = runtime.worktreeDragState.draggingWorktreeId
  const hiddenDragRanges = useDraggedSubtreeRanges(projection, draggingWorktreeId)
  const rowContext = buildWorktreeVirtualRowContext({
    projectGroupColors: groupColors,
    dragUnitsByRow:
      runtime.worktreeDragState.previewOffsetsByWorktreeId.size > 0
        ? rowGeometry.getRanges(draggingWorktreeId).byRow
        : EMPTY_DRAG_UNITS_BY_ROW,
    hiddenDragRanges,
    props: rowProps,
    projection,
    activeFamilyRoots,
    renderRows,
    firstHeaderIndex,
    virtualization,
    measureVirtualRowElement,
    settings,
    projectActions,
    newCardStyle,
    newCardStyleV2,
    projectGroups,
    session,
    runtime,
    primaryActive,
    reveal,
    statusDrag,
    nativeDrag,
    headerDrag,
    projectHeaderHostContexts,
    getCachedFolderWorkspacePathStatus,
    getLineageToggleHandler,
    toggleGroupWithScrollAnchor,
    onRowClickCapture: handleWorktreeRowClickCapture,
    onRowPointerDown: handleWorktreeRowPointerDown
  })

  return (
    <div
      data-worktree-sidebar-container
      data-contextual-tour-target="workspace-list"
      className="relative min-h-0 flex-1"
    >
      <div
        ref={setScrollRootRef}
        data-worktree-sidebar
        tabIndex={0}
        role="listbox"
        aria-label={t('auto.components.sidebar.WorktreeList.bfbedc547b', 'Worktrees')}
        aria-orientation="vertical"
        aria-multiselectable="true"
        aria-activedescendant={getActiveDescendantOptionId({
          activeWorktreeId: props.focusedWorktree?.id ?? rowProps.activeWorktreeId,
          activeWorkspaceExecutionHostId: props.focusedWorktree
            ? (props.focusedWorkspaceExecutionHostId ?? null)
            : rowProps.activeWorkspaceExecutionHostId,
          primaryActiveRowKey: primaryActive.primaryActiveWorktreeRow?.rowKey,
          pinnedDisplayPolicy,
          renderRows,
          virtualItems
        })}
        {...keyboardNav.containerProps}
        onPointerDown={handleScrollPointerDown}
        onTouchMove={markDirectScrollInput}
        onWheel={markDirectScrollInput}
        onDragOver={nativeDrag.handleWorktreeDragOver}
        onDrop={nativeDrag.handleWorktreeDrop}
        className="worktree-sidebar-scrollbar h-full overflow-y-auto overflow-x-hidden pl-1 outline-none not-data-[pointer-focus]:focus-visible:ring-1 not-data-[pointer-focus]:focus-visible:ring-ring not-data-[pointer-focus]:focus-visible:ring-inset pt-px"
        style={WORKTREE_SIDEBAR_SCROLL_STYLE}
      >
        <div
          role="presentation"
          data-worktree-sidebar-content
          className="relative w-full"
          style={{ height: `${virtualization.virtualizer.getTotalSize()}px` }}
        >
          <ProjectGroupBackgrounds colors={groupColors} virtualItems={virtualItems} />
          {renderWorktreeSidebarDropIndicators({
            headerDrag,
            worktreeDragState: runtime.worktreeDragState
          })}
          {renderWorktreeVirtualRows(rowContext, virtualItems, t)}
        </div>
      </div>
      {showScrollToTop ? <WorktreeListScrollToTopButton onClick={scrollToTop} /> : null}
    </div>
  )
})
