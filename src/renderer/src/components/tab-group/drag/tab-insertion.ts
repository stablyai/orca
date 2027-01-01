import { useCallback, useState } from 'react'
import type { DragEndEvent, DragMoveEvent, DragOverEvent } from '@dnd-kit/core'
import type { TabDragItemData } from './tab-drag-data'
import { collisionVisibleBounds } from './tab-drag-collision'

// Keep tabs anchored and draw the insertion bar on the hovered tab’s before/after edge.
export type HoveredTabInsertion = {
  activeVisibleTabId?: string
  groupId: string
  visibleTabId: string
  side: 'left' | 'right'
  /** Set when the target edge is scrolled out of the strip, where a tab's own bar can't be seen. */
  clippedEdge?: 'left' | 'right'
}

type TabIndicatorEdge = {
  visibleTabId: string
  side: 'left' | 'right'
}

export function resolveTabInsertion(
  event: DragMoveEvent | DragOverEvent | DragEndEvent,
  isTabDragData: (value: unknown) => value is TabDragItemData,
  getDragCenter: (event: DragMoveEvent | DragOverEvent | DragEndEvent) => {
    x: number
    y: number
  } | null
): (HoveredTabInsertion & { unifiedTabId: string }) | null {
  const overData = event.over?.data.current
  const activeData = event.active.data.current
  if (!event.over || !isTabDragData(activeData) || !isTabDragData(overData)) {
    return null
  }
  if (activeData.unifiedTabId === overData.unifiedTabId) {
    return null
  }
  const center = getDragCenter(event)
  if (!center) {
    return null
  }
  const overId = event.over.id
  const visible = collisionVisibleBounds(
    event.collisions?.find((collision) => collision.id === overId)
  )
  const rect = visible?.rect ?? event.over.rect
  const midpoint = rect.left + rect.width / 2
  const side = center.x < midpoint && !overData.fixedFirst ? 'left' : 'right'
  const clamp = overData.fixedFirst
    ? !activeData.isPinned
    : !!activeData.isPinned !== !!overData.isPinned
  const edge = clamp ? overData.pinEdge?.() : undefined
  if (edge?.unifiedTabId === activeData.unifiedTabId) {
    return null
  }
  const clipped = side === 'left' ? visible?.clippedLeft : visible?.clippedRight
  return {
    groupId: overData.groupId,
    activeVisibleTabId: activeData.visibleTabId,
    visibleTabId: edge?.visibleTabId ?? overData.visibleTabId,
    unifiedTabId: edge?.unifiedTabId ?? overData.unifiedTabId,
    side: edge?.side ?? side,
    clippedEdge: !edge && clipped ? side : undefined
  }
}

export function resolveTabIndicatorEdges(
  orderedVisibleTabIds: string[],
  hoveredTabInsertion: HoveredTabInsertion | null,
  wrapTabs = false
): TabIndicatorEdge[] {
  if (!hoveredTabInsertion || orderedVisibleTabIds.length === 0) {
    return []
  }

  const hoveredIndex = orderedVisibleTabIds.indexOf(hoveredTabInsertion.visibleTabId)
  if (hoveredIndex === -1) {
    return []
  }

  const insertionIndex = hoveredIndex + (hoveredTabInsertion.side === 'right' ? 1 : 0)
  const active = hoveredTabInsertion.activeVisibleTabId
  if (
    active &&
    (orderedVisibleTabIds[insertionIndex] === active ||
      orderedVisibleTabIds[insertionIndex - 1] === active)
  ) {
    return []
  }
  // The next tab can start another row, so keep the bar on the hovered one.
  if (wrapTabs) {
    return [{ visibleTabId: hoveredTabInsertion.visibleTabId, side: hoveredTabInsertion.side }]
  }
  if (insertionIndex < orderedVisibleTabIds.length) {
    return [{ visibleTabId: orderedVisibleTabIds[insertionIndex]!, side: 'left' }]
  }
  return [{ visibleTabId: orderedVisibleTabIds[insertionIndex - 1]!, side: 'right' }]
}

function equal(a: HoveredTabInsertion | null, b: HoveredTabInsertion | null): boolean {
  if (a === b) {
    return true
  }
  return (
    a !== null &&
    b !== null &&
    a.groupId === b.groupId &&
    a.activeVisibleTabId === b.activeVisibleTabId &&
    a.visibleTabId === b.visibleTabId &&
    a.side === b.side &&
    a.clippedEdge === b.clippedEdge
  )
}

export function useHoveredTabInsertion(
  isTabDragData: (value: unknown) => value is TabDragItemData,
  getDragCenter: (event: DragMoveEvent | DragOverEvent) => { x: number; y: number } | null
): {
  hoveredTabInsertion: HoveredTabInsertion | null
  update: (event: DragMoveEvent | DragOverEvent) => void
  clear: () => void
} {
  const [hoveredTabInsertion, setHoveredTabInsertion] = useState<HoveredTabInsertion | null>(null)
  const update = useCallback(
    (event: DragMoveEvent | DragOverEvent) => {
      const next = resolveTabInsertion(event, isTabDragData, getDragCenter)
      setHoveredTabInsertion((prev) => (equal(prev, next) ? prev : next))
    },
    [isTabDragData, getDragCenter]
  )
  const clear = useCallback(() => setHoveredTabInsertion(null), [])
  return { hoveredTabInsertion, update, clear }
}
