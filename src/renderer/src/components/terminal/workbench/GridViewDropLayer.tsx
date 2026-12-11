import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  addToGridView,
  gridViewDropSides,
  removeFromGridView,
  type GridViewCellRect,
  type GridViewColumns,
  type GridViewDropSide
} from '@/lib/workspace/grid-view/grid-view-layout'
import {
  getGridViewDragSource,
  registerGridViewDropResolver,
  subscribeGridViewSidebarDrag,
  type GridViewDropTarget
} from '@/lib/workspace/grid-view/grid-view-sidebar-drag'

const PREVIEW_BY_SIDE: Record<GridViewDropSide, { x: number; y: number; w: number; h: number }> = {
  left: { x: 0, y: 0, w: 0.5, h: 1 },
  right: { x: 0.5, y: 0, w: 0.5, h: 1 },
  top: { x: 0, y: 0, w: 1, h: 0.5 },
  bottom: { x: 0, y: 0.5, w: 1, h: 0.5 }
}

function nearestSide(
  x: number,
  y: number,
  sides: readonly GridViewDropSide[]
): GridViewDropSide | null {
  const distance: Record<GridViewDropSide, number> = {
    left: x,
    right: 1 - x,
    top: y,
    bottom: 1 - y
  }
  return sides.reduce<GridViewDropSide | null>(
    (best, side) => (best === null || distance[side] < distance[best] ? side : best),
    null
  )
}

const ALL_SIDES: readonly GridViewDropSide[] = ['left', 'right', 'top', 'bottom']

/** A cell outside the view (focus mode on another workspace) takes a drop anywhere while the view has room. */
function dropSidesFor(columns: GridViewColumns, anchorId: string): readonly GridViewDropSide[] {
  if (columns.some((column) => column.includes(anchorId))) {
    return gridViewDropSides(columns, anchorId)
  }
  return addToGridView(columns, anchorId) ? ALL_SIDES : []
}

/**
 * Targets for a sidebar workspace dragged over the workbench: left/right of a cell adds a column,
 * top/bottom adds a cell to that column; sides past the limits are not offered.
 */
export function GridViewDropLayer({
  columns,
  rects
}: {
  /** The shown grid, or the active workspace alone when no grid shows. */
  columns: GridViewColumns
  rects: readonly GridViewCellRect[]
}): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [hover, setHover] = useState<GridViewDropTarget | null>(null)
  const [dragging, setDragging] = useState(false)
  const resolve = useCallback(
    (x: number, y: number) => {
      const box = rootRef.current?.getBoundingClientRect()
      if (!box || x < box.left || x > box.right || y < box.top || y > box.bottom) {
        return null
      }
      const fx = (x - box.left) / box.width
      const fy = (y - box.top) / box.height
      const rect = rects.find(
        (cell) =>
          fx >= cell.left &&
          fx <= cell.left + cell.width &&
          fy >= cell.top &&
          fy <= cell.top + cell.height
      )
      // A cell moved by its header can't drop on itself; its own slot is free for the others.
      const sourceId = getGridViewDragSource()
      const side =
        rect && rect.workspaceId !== sourceId
          ? nearestSide(
              (fx - rect.left) / rect.width,
              (fy - rect.top) / rect.height,
              dropSidesFor(
                sourceId ? removeFromGridView(columns, sourceId) : columns,
                rect.workspaceId
              )
            )
          : null
      return { target: rect && side ? { columns, anchorId: rect.workspaceId, side } : null }
    },
    [columns, rects]
  )
  useEffect(() => registerGridViewDropResolver(resolve), [resolve])
  useEffect(
    () =>
      subscribeGridViewSidebarDrag((pointer) => {
        setDragging(pointer !== null)
        setHover(pointer ? (resolve(pointer.x, pointer.y)?.target ?? null) : null)
      }),
    [resolve]
  )
  const rect = hover ? rects.find((cell) => cell.workspaceId === hover.anchorId) : undefined
  const preview = hover ? PREVIEW_BY_SIDE[hover.side] : null
  return (
    <div
      ref={rootRef}
      // While dragging it takes the pointer: webviews would otherwise swallow the moves and the release.
      className={`absolute inset-0 z-30 ${dragging ? 'cursor-grabbing' : 'pointer-events-none'}`}
      data-grid-view-drop-layer=""
    >
      {rect && preview ? (
        <div
          className="absolute border-2 border-grid-view-active bg-grid-view-active/15"
          style={{
            left: `${(rect.left + preview.x * rect.width) * 100}%`,
            top: `${(rect.top + preview.y * rect.height) * 100}%`,
            width: `${preview.w * rect.width * 100}%`,
            height: `${preview.h * rect.height * 100}%`
          }}
          data-grid-view-drop-preview={hover?.side}
        />
      ) : null}
    </div>
  )
}
