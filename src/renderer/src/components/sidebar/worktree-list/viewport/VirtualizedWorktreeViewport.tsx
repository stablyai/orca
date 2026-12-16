import { useRuntimeProjectViewport } from '@/hooks/ipc-events/workspace-catalog/runtime-project-viewport'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import React, { useImperativeHandle, useLayoutEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { createProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import { selectSidebarLineageParentIdentities } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { useProjectHeaderHostContexts } from './use-project-header-host-contexts'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { useWorktreeListScrollToTop } from './use-scroll-to-top'
import { WorktreeListScrollToTopButton } from './WorktreeListScrollToTopButton'
import { renderWorktreeSidebarDropIndicators } from './drop-indicators'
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
import type { SidebarKeyboardPreview } from '../navigation/sidebar-keyboard-cycle-state'
import { useWorktreeRowGeometry } from './use-row-geometry'
import { useWorktreeListVirtualizer } from './use-virtualizer'
import { useWorktreeNativeDrag } from '../drag/use-native-drag'
import { useWorktreePointerDrag } from '../drag/use-pointer-drag'
import { useWorktreeSidebarHeaderDrag } from '../drag/use-header-drag'
import type { WorktreeSidebarScrollSuppression } from './use-scroll-suppression'
import { EMPTY_PROJECT_GROUPS, type VirtualizedWorktreeViewportProps } from './viewport-props'
import { useWorktreeDropCommitContext } from '../drag/use-drop-commit-context'
import { buildWorktreeVirtualRowContext } from './virtual-row-context'
import { useRepoHeaderProjectActions } from './use-repo-header-project-actions'
import { renderWorktreeVirtualRows } from '../rows/virtual-row-dispatch'
import { selectDrawnWorktreeCardStyle } from '@/store/appearance/worktree-card-style'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'

const EMPTY_HOST_OPTIONS: NonNullable<VirtualizedWorktreeViewportProps['hostOptions']> = []

const EMPTY_DRAG_UNITS_BY_ROW: ReadonlyMap<number, { identity: string }> = new Map()

export const VirtualizedWorktreeViewport = React.memo(function VirtualizedWorktreeViewport({
  viewport: props,
  scrollRef,
  scrollSuppression,
  scrollElement,
  keyboardPreview,
  nativeDragRef
}: {
  viewport: VirtualizedWorktreeViewportProps
  scrollRef: React.RefObject<HTMLDivElement | null>
  scrollSuppression: WorktreeSidebarScrollSuppression
  scrollElement: HTMLDivElement
  keyboardPreview: SidebarKeyboardPreview | null
  nativeDragRef: React.RefObject<ReturnType<typeof useWorktreeNativeDrag> | null>
}) {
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
  const settings = useAppStoreKey('settings')
  const ownershipIndex = useWindowOwnershipIndex()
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
  const projectActions = useRepoHeaderProjectActions(props, settings)

  const reveal = useSidebarRevealHighlight()
  const { markDirectScrollInput } = scrollSuppression
  const programmaticScrollMarks = useMemo(() => createProgrammaticScrollMarks(), [])

  const rowProps = useMemo(
    () => withKeyboardPreview(props, keyboardPreview),
    [keyboardPreview, props]
  )

  const renderRows = rows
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

  useImperativeHandle(nativeDragRef, () => nativeDrag, [nativeDrag])

  const { cancelPendingRevealFrames, clearRevealHighlightFrame, clearRevealHighlightTimeout } =
    reveal
  const { clearWorktreeDrag } = runtime
  useLayoutEffect(() => {
    return () => {
      cancelPendingRevealFrames()
      clearRevealHighlightFrame()
      clearRevealHighlightTimeout()
      clearWorktreeDrag()
    }
  }, [
    cancelPendingRevealFrames,
    clearRevealHighlightFrame,
    clearRevealHighlightTimeout,
    clearWorktreeDrag
  ])

  const activeDescendant = getActiveDescendantOptionId({
    activeWorktreeId: props.focusedWorktree?.id ?? rowProps.activeWorktreeId,
    activeWorkspaceExecutionHostId: props.focusedWorktree
      ? (props.focusedWorkspaceExecutionHostId ?? null)
      : rowProps.activeWorkspaceExecutionHostId,
    primaryActiveRowKey: primaryActive.primaryActiveWorktreeRow?.rowKey,
    pinnedDisplayPolicy,
    renderRows,
    virtualItems
  })
  useLayoutEffect(() => {
    if (!activeDescendant) {
      return
    }
    scrollElement.setAttribute('aria-activedescendant', activeDescendant)
    return () => scrollElement.removeAttribute('aria-activedescendant')
  }, [activeDescendant, scrollElement])

  const draggingWorktreeId = runtime.worktreeDragState.draggingWorktreeId
  const hiddenDragRanges = useDraggedSubtreeRanges(projection, draggingWorktreeId)
  const rowContext = buildWorktreeVirtualRowContext({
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
    ownershipIndex,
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
    <>
      <div
        role="presentation"
        data-worktree-sidebar-content
        className="relative w-full"
        style={{ height: `${virtualization.virtualizer.getTotalSize()}px` }}
      >
        {renderWorktreeSidebarDropIndicators({
          headerDrag,
          worktreeDragState: runtime.worktreeDragState
        })}
        {renderWorktreeVirtualRows(rowContext, virtualItems, t)}
      </div>
      {showScrollToTop && scrollElement.parentElement
        ? createPortal(
            <WorktreeListScrollToTopButton onClick={scrollToTop} />,
            scrollElement.parentElement
          )
        : null}
    </>
  )
})
