import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { GitHubProjectViewSummary } from '#shared/github/projects/project-types'
import {
  moveProjectViewIdByOffset,
  reorderProjectViewIds,
  type ProjectViewDropPlacement
} from '#shared/github/projects/project-view-order'

const TAB_DRAG_MIME = 'application/x-orca-project-view-tab'

export type ProjectViewTabDropTarget = {
  viewId: string
  placement: ProjectViewDropPlacement
}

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
  const tabFocusRefs = useRef(new Map<string, HTMLElement>())
  const pendingFocusViewIdRef = useRef<string | null>(null)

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

  const registerTabFocusElement = useCallback((viewId: string, node: HTMLElement | null) => {
    if (node) {
      tabFocusRefs.current.set(viewId, node)
    } else {
      tabFocusRefs.current.delete(viewId)
    }
  }, [])

  useLayoutEffect(() => {
    const viewId = pendingFocusViewIdRef.current
    if (!viewId) {
      return
    }
    pendingFocusViewIdRef.current = null
    tabFocusRefs.current.get(viewId)?.focus()
  }, [views])

  const resolveEffectiveDrop = useCallback(
    (draggedId: string, targetId: string, placement: ProjectViewDropPlacement): string[] | null => {
      const nextIds = reorderProjectViewIds(orderedViewIds, draggedId, targetId, placement)
      return sameStringOrder(orderedViewIds, nextIds) ? null : nextIds
    },
    [orderedViewIds]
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
      event.preventDefault()
      event.stopPropagation()
      const placement = placementFromPointer(event)
      if (!resolveEffectiveDrop(draggedId, targetViewId, placement)) {
        event.dataTransfer.dropEffect = 'none'
        setDropTarget((current) => (current ? null : current))
        return
      }
      event.dataTransfer.dropEffect = 'move'
      setDropTarget((current) =>
        current?.viewId === targetViewId && current.placement === placement
          ? current
          : { viewId: targetViewId, placement }
      )
    },
    [canReorder, resolveEffectiveDrop]
  )

  const handleTabDrop = useCallback(
    (targetViewId: string, event: React.DragEvent<HTMLDivElement>) => {
      const draggedId = event.dataTransfer.getData(TAB_DRAG_MIME) || draggingViewIdRef.current
      if (!canReorder || !draggedId) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      const nextIds = resolveEffectiveDrop(draggedId, targetViewId, placementFromPointer(event))
      clearDragState()
      if (nextIds) {
        onReorder(nextIds)
      }
    },
    [canReorder, clearDragState, onReorder, resolveEffectiveDrop]
  )

  const handleStripDragOver = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      const draggedId = draggingViewIdRef.current
      const lastView = views.at(-1)
      if (
        !canReorder ||
        !draggedId ||
        !lastView ||
        event.target !== event.currentTarget ||
        !hasTabDragType(event.dataTransfer)
      ) {
        return
      }
      event.preventDefault()
      if (!resolveEffectiveDrop(draggedId, lastView.id, 'after')) {
        event.dataTransfer.dropEffect = 'none'
        setDropTarget((current) => (current ? null : current))
        return
      }
      event.dataTransfer.dropEffect = 'move'
      setDropTarget((current) =>
        current?.viewId === lastView.id && current.placement === 'after'
          ? current
          : { viewId: lastView.id, placement: 'after' }
      )
    },
    [canReorder, resolveEffectiveDrop, views]
  )

  const handleStripDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      const draggedId = event.dataTransfer.getData(TAB_DRAG_MIME) || draggingViewIdRef.current
      const lastView = views.at(-1)
      if (!canReorder || !draggedId || !lastView || event.target !== event.currentTarget) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      const nextIds = resolveEffectiveDrop(draggedId, lastView.id, 'after')
      clearDragState()
      if (nextIds) {
        onReorder(nextIds)
      }
    },
    [canReorder, clearDragState, onReorder, resolveEffectiveDrop, views]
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
      const nextIds = moveProjectViewIdByOffset(orderedViewIds, viewId, offset)
      if (sameStringOrder(orderedViewIds, nextIds)) {
        return
      }
      if (restoreFocus) {
        pendingFocusViewIdRef.current = viewId
      }
      onReorder(nextIds)
    },
    [canReorder, onReorder, orderedViewIds]
  )

  return {
    canReorder,
    draggingViewId,
    dropTarget,
    clearDragState,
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
