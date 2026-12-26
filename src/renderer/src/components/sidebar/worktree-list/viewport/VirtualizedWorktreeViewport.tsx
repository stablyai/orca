import { useRuntimeProjectViewport } from '@/hooks/ipc-events/workspace-catalog/runtime-project-viewport'
import React, { useCallback, useImperativeHandle, useLayoutEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAppStore } from '@/store'
import { createProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import { useProjectHeaderHostContexts } from './use-project-header-host-contexts'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { useWorktreeListScrollToTop } from './use-scroll-to-top'
import { WorktreeListScrollToTopButton } from './WorktreeListScrollToTopButton'
import { PinnedWorkspacePickerPopover } from '../rows/PinnedWorkspacePickerPopover'
import { renderWorktreeSidebarDropIndicators } from './drop-indicators'
import { getActiveDescendantOptionId } from '../navigation/active-descendant-option'
import { useDraggedSubtreeRanges, useLineageRowProjection } from '../listing/lineage-row-projection'
import { useFolderWorkspacePathStatusRows } from '../listing/use-folder-path-statuses'
import { useGroupToggleWithScrollAnchor } from './use-group-toggle'
import { usePrimaryActiveWorktreeRow } from '../navigation/use-active-row'
import type { SidebarRevealHighlight } from '../navigation/use-reveal-highlight'
import { useVirtualRowMeasurementSync } from './use-row-measurement'
import { useVisiblePrRefreshReporting } from './use-visible-review-refresh'
import { useWorkspaceStatusRowDrag } from '../drag/use-status-row-drag'
import { useWorktreeDragRuntime } from '../drag/use-runtime'
import { WORKTREE_ROW_DRAG_INITIAL_STATE } from '../drag/row-state'
import { useWorktreeDragSession } from '../drag/use-session'
import { useWorktreeDocumentDrop } from '../drag/use-document-drop'
import { useWorktreeLineageDropCommit } from '../drag/use-lineage-drop-commit'
import { withKeyboardPreview } from '../navigation/use-keyboard'
import type { SidebarKeyboardPreview } from '../navigation/sidebar-keyboard-cycle-state'
import { useWorktreeRowGeometry } from './use-row-geometry'
import { useWorktreeListVirtualizer, type WorktreeListVirtualizer } from './use-virtualizer'
import { useWorktreeNativeDrag } from '../drag/use-native-drag'
import { getLiftedWorkspaceRows, type WorktreeLift } from '../drag/lifted-workspace-rows'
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
  contentRef,
  scrollRef,
  scrollSuppression,
  scrollElement,
  keyboardPreview,
  reveal,
  virtualizerRef,
  nativeDragRef
}: {
  viewport: VirtualizedWorktreeViewportProps
  contentRef: React.Ref<HTMLDivElement>
  scrollRef: React.RefObject<HTMLDivElement | null>
  scrollSuppression: WorktreeSidebarScrollSuppression
  scrollElement: HTMLDivElement
  keyboardPreview: SidebarKeyboardPreview | null
  reveal: SidebarRevealHighlight
  virtualizerRef: React.Ref<WorktreeListVirtualizer['virtualizer']>
  nativeDragRef: React.RefObject<ReturnType<typeof useWorktreeNativeDrag> | null>
}) {
  const t = useTranslate()
  useUiLanguageRevision()
  const {
    rows,
    settings,
    groupBy,
    pinnedDisplayPolicy,
    activeWorktreeId,
    toggleGroup,
    repoMap,
    worktreeMap,
    worktreeLineageById,
    workspaceStatuses,
    projectGroups = EMPTY_PROJECT_GROUPS,
    scrollOffsetRef,
    scrollAnchorRef
  } = props
  const ownershipIndex = useWindowOwnershipIndex()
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

  const [worktreeLift, setWorktreeLift] = useState<WorktreeLift | null>(null)
  const virtualization = useWorktreeListVirtualizer({
    renderRows,
    lifted: useMemo(
      () => getLiftedWorkspaceRows(renderRows, projection, worktreeLift),
      [projection, renderRows, worktreeLift]
    ),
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
    onWorkspaceBoardDragPreviewCancel: props.onWorkspaceBoardDragPreviewCancel,
    setWorktreeLift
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
  const [pinnedPickerOpen, setPinnedPickerOpen] = useState(false)
  const [pinnedPickerAnchor, setPinnedPickerAnchor] = useState<HTMLElement | null>(null)
  const openPinnedPicker = useCallback((anchorElement: HTMLElement) => {
    setPinnedPickerAnchor(anchorElement)
    setPinnedPickerOpen(true)
  }, [])
  const handlePinnedPickerOpenChange = useCallback((open: boolean) => {
    setPinnedPickerOpen(open)
  }, [])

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

  const { toggleGroupWithScrollAnchor, getLineageToggleHandler, recordSectionToggleScrollAnchor } =
    useGroupToggleWithScrollAnchor({
      scrollRef,
      scrollAnchorRef,
      activeStickyRef: virtualization.activeStickyRef,
      renderRows,
      toggleGroup
    })
  useImperativeHandle(
    props.recordSectionToggleScrollAnchorRef,
    () => recordSectionToggleScrollAnchor,
    [recordSectionToggleScrollAnchor]
  )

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
    worktreeLift,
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

  useImperativeHandle(virtualizerRef, () => virtualization.virtualizer, [
    virtualization.virtualizer
  ])

  const { clearWorktreeDrag } = runtime
  useLayoutEffect(() => clearWorktreeDrag, [clearWorktreeDrag])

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

  // Once the dragged card has left the list, the rows close up as for any card that goes.
  const grabbedId = runtime.worktreeDragState.draggingWorktreeId
  const worktreeDragState =
    grabbedId === null || projection.occurrencesByIdentity.has(grabbedId)
      ? runtime.worktreeDragState
      : WORKTREE_ROW_DRAG_INITIAL_STATE
  const draggingWorktreeId = worktreeDragState.draggingWorktreeId
  const hiddenDragRanges = useDraggedSubtreeRanges(projection, draggingWorktreeId)
  const rowContext = buildWorktreeVirtualRowContext({
    dragUnitsByRow:
      worktreeDragState.previewOffsetsByWorktreeId.size > 0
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
    runtime: { ...runtime, worktreeDragState },
    primaryActive,
    reveal,
    statusDrag,
    headerDrag,
    projectHeaderHostContexts,
    getCachedFolderWorkspacePathStatus,
    getLineageToggleHandler,
    toggleGroupWithScrollAnchor,
    onOpenPinnedPicker: openPinnedPicker,
    onRowClickCapture: handleWorktreeRowClickCapture,
    onRowPointerDown: handleWorktreeRowPointerDown
  })

  return (
    <>
      <div
        ref={contentRef}
        role="presentation"
        data-worktree-sidebar-content
        className="relative w-full"
        style={{ height: `${virtualization.virtualizer.getTotalSize()}px` }}
      >
        {renderWorktreeSidebarDropIndicators({
          headerDrag,
          worktreeDragState
        })}
        {renderWorktreeVirtualRows(rowContext, virtualItems, t)}
      </div>
      <PinnedWorkspacePickerPopover
        open={pinnedPickerOpen}
        anchorElement={pinnedPickerAnchor}
        onOpenChange={handlePinnedPickerOpenChange}
        occurrencePlan={props.occurrencePlan}
        repoMap={props.repoMap}
        defaultHostId={props.defaultHostId}
      />
      {showScrollToTop && scrollElement.parentElement
        ? createPortal(
            <WorktreeListScrollToTopButton onClick={scrollToTop} />,
            scrollElement.parentElement
          )
        : null}
    </>
  )
})
