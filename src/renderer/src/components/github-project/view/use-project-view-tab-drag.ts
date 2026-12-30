import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { GitHubProjectViewSummary } from '#shared/github/projects/project-types'
import {
  moveProjectViewIdByOffset,
  reconcilePendingProjectViewOrder,
  reorderProjectViewIds,
  resolveActiveProjectViewOrder,
  resolveProjectViewStripDropTarget,
  type ProjectViewDropPlacement,
  type ProjectViewTabDropTarget,
  type ProjectViewTabSlotBounds
} from '#shared/github/projects/project-view-order'

const TAB_DRAG_MIME = 'application/x-orca-project-view-tab'

function sameStringOrder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index])
}

function hasTabDragType(dataTransfer: DataTransfer | null): boolean {
  return Boolean(dataTransfer && Array.from(dataTransfer.types).includes(TAB_DRAG_MIME))
}

function placementFromPointer(event: React.DragEvent<HTMLDivElement>): ProjectViewDropPlacement {
  const rect = event.currentTarget.getBoundingClientRect()
  return event.clientX < rect.left + rect.width / 2 ? 'before' : 'after'
}

function readStripTabSlotBounds(stripElement: HTMLDivElement): ProjectViewTabSlotBounds[] {
  const bounds: ProjectViewTabSlotBounds[] = []
  for (const element of stripElement.querySelectorAll('[data-project-view-tab-id]')) {
    if (!(element instanceof HTMLElement)) {
      continue
    }
    const viewId = element.dataset.projectViewTabId
    if (!viewId) {
      continue
    }
    const rect = element.getBoundingClientRect()
    bounds.push({ viewId, left: rect.left, right: rect.right })
  }
  return bounds
}

function useTabFocusRestoration(views: readonly GitHubProjectViewSummary[]) {
  const tabFocusRefs = useRef(new Map<string, HTMLElement>())
  const pendingFocusViewIdRef = useRef<string | null>(null)

  const registerTabFocusElement = useCallback((viewId: string, node: HTMLElement | null) => {
    if (node) {
      tabFocusRefs.current.set(viewId, node)
    } else {
      tabFocusRefs.current.delete(viewId)
    }
  }, [])

  const scheduleFocusRestore = useCallback((viewId: string) => {
    pendingFocusViewIdRef.current = viewId
  }, [])

  useLayoutEffect(() => {
    const viewId = pendingFocusViewIdRef.current
    if (!viewId) {
      return
    }
    pendingFocusViewIdRef.current = null
    tabFocusRefs.current.get(viewId)?.focus()
  }, [views])

  return { registerTabFocusElement, scheduleFocusRestore }
}

function usePendingTabOrder(
  orderedViewIds: readonly string[],
  onReorder: (nextViewIds: string[]) => void
) {
  const pendingOrderRef = useRef<string[] | null>(null)

  // Clear pending local order once persisted props catch up or the view set/project changes.
  useEffect(() => {
    pendingOrderRef.current = reconcilePendingProjectViewOrder(
      orderedViewIds,
      pendingOrderRef.current
    )
  }, [orderedViewIds])

  const clearPendingOrder = useCallback(() => {
    pendingOrderRef.current = null
  }, [])

  const resolveEffectiveDrop = useCallback(
    (draggedId: string, target: ProjectViewTabDropTarget): string[] | null => {
      const baseOrder = resolveActiveProjectViewOrder(orderedViewIds, pendingOrderRef.current)
      const nextIds = reorderProjectViewIds(baseOrder, draggedId, target.viewId, target.placement)
      return sameStringOrder(baseOrder, nextIds) ? null : nextIds
    },
    [orderedViewIds]
  )

  const resolveEffectiveOffsetMove = useCallback(
    (viewId: string, offset: -1 | 1): string[] | null => {
      const baseOrder = resolveActiveProjectViewOrder(orderedViewIds, pendingOrderRef.current)
      const nextIds = moveProjectViewIdByOffset(baseOrder, viewId, offset)
      return sameStringOrder(baseOrder, nextIds) ? null : nextIds
    },
    [orderedViewIds]
  )

  const commitReorder = useCallback(
    (nextIds: string[]) => {
      pendingOrderRef.current = nextIds
      onReorder(nextIds)
    },
    [onReorder]
  )

  return {
    clearPendingOrder,
    resolveEffectiveDrop,
    resolveEffectiveOffsetMove,
    commitReorder
  }
}

export function useProjectViewTabDrag({
  views,
  onReorder
}: {
  views: readonly GitHubProjectViewSummary[]
  onReorder: (nextViewIds: string[]) => void
}) {
  const canReorder = views.length > 1
  const orderedViewIds = useMemo(() => views.map((view) => view.id), [views])
  const [draggingViewId, setDraggingViewId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<ProjectViewTabDropTarget | null>(null)
  const draggingViewIdRef = useRef<string | null>(null)
  const { registerTabFocusElement, scheduleFocusRestore } = useTabFocusRestoration(views)
  const { clearPendingOrder, resolveEffectiveDrop, resolveEffectiveOffsetMove, commitReorder } =
    usePendingTabOrder(orderedViewIds, onReorder)

  const clearDragState = useCallback(() => {
    draggingViewIdRef.current = null
    setDraggingViewId(null)
    setDropTarget(null)
  }, [])

  // Esc or drops outside the strip must still clear active drag visuals.
  useEffect(() => {
    if (!draggingViewId) {
      return
    }
    const handleDocumentDragEnd = (): void => clearDragState()
    document.addEventListener('dragend', handleDocumentDragEnd, true)
    return () => {
      document.removeEventListener('dragend', handleDocumentDragEnd, true)
    }
  }, [clearDragState, draggingViewId])

  const applyDragOverTarget = useCallback(
    (
      draggedId: string,
      target: ProjectViewTabDropTarget,
      event: React.DragEvent<HTMLDivElement>
    ) => {
      event.preventDefault()
      if (!resolveEffectiveDrop(draggedId, target)) {
        event.dataTransfer.dropEffect = 'none'
        setDropTarget((current) => (current ? null : current))
        return
      }
      event.dataTransfer.dropEffect = 'move'
      setDropTarget((current) =>
        current?.viewId === target.viewId && current.placement === target.placement
          ? current
          : target
      )
    },
    [resolveEffectiveDrop]
  )

  const applyDropTarget = useCallback(
    (
      draggedId: string,
      target: ProjectViewTabDropTarget,
      event: React.DragEvent<HTMLDivElement>
    ) => {
      event.preventDefault()
      event.stopPropagation()
      const nextIds = resolveEffectiveDrop(draggedId, target)
      clearDragState()
      if (nextIds) {
        commitReorder(nextIds)
      }
    },
    [clearDragState, commitReorder, resolveEffectiveDrop]
  )

  const handleTabDragStart = useCallback(
    (viewId: string, event: React.DragEvent<HTMLDivElement>) => {
      if (!canReorder) {
        event.preventDefault()
        return
      }
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData(TAB_DRAG_MIME, viewId)
      draggingViewIdRef.current = viewId
      setDraggingViewId(viewId)
      setDropTarget(null)
    },
    [canReorder]
  )

  const handleTabDragOver = useCallback(
    (targetViewId: string, event: React.DragEvent<HTMLDivElement>) => {
      const draggedId = draggingViewIdRef.current
      if (!canReorder || !draggedId || !hasTabDragType(event.dataTransfer)) {
        return
      }
      event.stopPropagation()
      applyDragOverTarget(
        draggedId,
        { viewId: targetViewId, placement: placementFromPointer(event) },
        event
      )
    },
    [applyDragOverTarget, canReorder]
  )

  const handleTabDrop = useCallback(
    (targetViewId: string, event: React.DragEvent<HTMLDivElement>) => {
      const draggedId = event.dataTransfer.getData(TAB_DRAG_MIME) || draggingViewIdRef.current
      if (!canReorder || !draggedId) {
        return
      }
      applyDropTarget(
        draggedId,
        { viewId: targetViewId, placement: placementFromPointer(event) },
        event
      )
    },
    [applyDropTarget, canReorder]
  )

  const handleStripDragOver = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      const draggedId = draggingViewIdRef.current
      if (
        !canReorder ||
        !draggedId ||
        event.target !== event.currentTarget ||
        !hasTabDragType(event.dataTransfer)
      ) {
        return
      }
      const target = resolveProjectViewStripDropTarget(
        readStripTabSlotBounds(event.currentTarget),
        event.clientX
      )
      if (target) {
        applyDragOverTarget(draggedId, target, event)
      }
    },
    [applyDragOverTarget, canReorder]
  )

  const handleStripDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      const draggedId = event.dataTransfer.getData(TAB_DRAG_MIME) || draggingViewIdRef.current
      if (!canReorder || !draggedId || event.target !== event.currentTarget) {
        return
      }
      const target = resolveProjectViewStripDropTarget(
        readStripTabSlotBounds(event.currentTarget),
        event.clientX
      )
      if (!target) {
        clearDragState()
        return
      }
      applyDropTarget(draggedId, target, event)
    },
    [applyDropTarget, canReorder, clearDragState]
  )

  const handleStripDragLeave = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    if (
      !(event.relatedTarget instanceof Node) ||
      !event.currentTarget.contains(event.relatedTarget)
    ) {
      setDropTarget(null)
    }
  }, [])

  const moveTabByOffset = useCallback(
    (viewId: string, offset: -1 | 1, restoreFocus: boolean) => {
      if (!canReorder) {
        return
      }
      const nextIds = resolveEffectiveOffsetMove(viewId, offset)
      if (!nextIds) {
        return
      }
      if (restoreFocus) {
        scheduleFocusRestore(viewId)
      }
      commitReorder(nextIds)
    },
    [canReorder, commitReorder, resolveEffectiveOffsetMove, scheduleFocusRestore]
  )

  return {
    canReorder,
    draggingViewId,
    dropTarget,
    clearDragState,
    clearPendingOrder,
    registerTabFocusElement,
    handleTabDragStart,
    handleTabDragOver,
    handleTabDrop,
    handleStripDragOver,
    handleStripDrop,
    handleStripDragLeave,
    moveTabByOffset
  }
}
