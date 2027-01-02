import { DndContext, DragOverlay } from '@dnd-kit/core'
import TabDragPreview from './drag/TabDragPreview'
import { TabDragProvider } from './drag/tab-drag-context'
import TabPaneColumnSplitDragOverlay from './drag/TabPaneColumnSplitDragOverlay'
import { useTabDragSplit } from './drag/useTabDragSplit'
import type { HoveredTabInsertion } from './drag/tab-insertion'

export type WorkspaceTabDragState = {
  isTabDragActive: boolean
  hoveredTabInsertion: HoveredTabInsertion | null
  setDragRootNode: (node: HTMLDivElement | null) => void
}

/** Share one drag scope across workspace strips and pane bodies so duplicate DndContexts cannot compete for the same tabs. */
export function WorkspaceTabDragLayer({
  worktreeId,
  enabled,
  children
}: {
  worktreeId: string
  /** False while hidden: a concealed surface must not register sensors that compete with the visible one. */
  enabled: boolean
  children: (drag: WorkspaceTabDragState) => React.ReactNode
}): React.JSX.Element {
  const dragSplit = useTabDragSplit({ worktreeId, enabled })

  return (
    <TabDragProvider
      isTabDragActive={dragSplit.activeDrag !== null}
      isTabDragActiveRef={dragSplit.isTabDragActiveRef}
      activeDragVisibleTabId={dragSplit.activeDrag?.visibleTabId ?? null}
    >
      <DndContext
        sensors={dragSplit.sensors}
        collisionDetection={dragSplit.collisionDetection}
        onDragStart={dragSplit.onDragStart}
        onDragMove={dragSplit.onDragMove}
        onDragOver={dragSplit.onDragOver}
        onDragEnd={dragSplit.onDragEnd}
        onDragCancel={dragSplit.onDragCancel}
        // Disable edge autoscroll because moving tabs re-resolve hover targets and create a multi-group feedback loop.
        autoScroll={false}
      >
        {children({
          isTabDragActive: dragSplit.activeDrag !== null,
          hoveredTabInsertion: dragSplit.hoveredTabInsertion,
          setDragRootNode: dragSplit.setDragRootNode
        })}
        {/* A stable sibling keeps Chromium from restyling every pane on drag after MathML loads. */}
        <div className="contents">
          {/* Unmount DragOverlay on drop to skip dnd-kit's extra animation commits. */}
          {dragSplit.activeDrag ? (
            // The place under the pointer is hit-tested; the wrapper must not be what is hit.
            <DragOverlay className="pointer-events-none" dropAnimation={null}>
              <TabDragPreview nodeRef={dragSplit.setTabPreviewNode} drag={dragSplit.activeDrag} />
            </DragOverlay>
          ) : null}
        </div>
        {dragSplit.hoveredDropTarget &&
        dragSplit.hoveredDropTarget.zone !== 'center' &&
        dragSplit.hoveredDropTarget.panelRect ? (
          <TabPaneColumnSplitDragOverlay
            panelRect={dragSplit.hoveredDropTarget.panelRect}
            zone={dragSplit.hoveredDropTarget.zone}
          />
        ) : null}
      </DndContext>
    </TabDragProvider>
  )
}
