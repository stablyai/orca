import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent
} from 'react'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  createSidebarDragPreview,
  setSidebarPointerDragDocumentStyles,
  updateSidebarDragPreviewPosition
} from '@/lib/dom/worktree-sidebar-pointer-drag-dom'
import {
  isHostHeaderActionTarget,
  readHostHeaderRects,
  type HostHeaderRect
} from './host-header-drag-dom'
import { START_SLACK_PX } from './worktree-sidebar-drag-autoscroll'
import { attachDragPointerWindowListeners } from './drag-pointer-listeners'
import type { DragPointerSession } from './drag-pointer-match'
import { isOutsideDropWindow } from '@/lib/workspace/ownership/window-drop'
import { swallowNextClickOnDragHandle } from './header-drag-click-swallow'

export type HostDragState = {
  draggingHostId: ExecutionHostId | null
  dropIndex: number | null
  dropIndicatorY: number | null
}

const INITIAL_STATE: HostDragState = {
  draggingHostId: null,
  dropIndex: null,
  dropIndicatorY: null
}

export type UseHostHeaderDragArgs = {
  orderedHostIds: readonly ExecutionHostId[]
  onCommit: (orderedIds: ExecutionHostId[]) => void
  getScrollContainer: () => HTMLElement | null
}

export type HostHeaderDragController = {
  state: HostDragState
  onHandlePointerDown: (event: ReactPointerEvent<HTMLElement>, hostId: ExecutionHostId) => void
}

const DRAG_THRESHOLD_PX = 4

export function useHostHeaderDrag({
  orderedHostIds,
  onCommit,
  getScrollContainer
}: UseHostHeaderDragArgs): HostHeaderDragController {
  const [state, setState] = useState<HostDragState>(INITIAL_STATE)
  const [sessionArmed, setSessionArmed] = useState(false)
  const latestDropIndexRef = useRef<number | null>(null)
  latestDropIndexRef.current = state.dropIndex
  const orderedIdsRef = useRef(orderedHostIds)
  orderedIdsRef.current = orderedHostIds
  const onCommitRef = useRef(onCommit)
  onCommitRef.current = onCommit
  const getContainerRef = useRef(getScrollContainer)
  getContainerRef.current = getScrollContainer

  const dragSessionRef = useRef<
    | (DragPointerSession & {
        hostId: ExecutionHostId
        headerRects: HostHeaderRect[]
        handleEl: HTMLElement
        startX: number
        startY: number
        promoted: boolean
        preview: HTMLElement | null
        previewOffsetX: number
        previewOffsetY: number
      })
    | null
  >(null)
  const deferredComputeFrameRef = useRef<number | null>(null)

  const clearDeferredComputeFrame = useCallback(() => {
    if (deferredComputeFrameRef.current !== null) {
      window.cancelAnimationFrame(deferredComputeFrameRef.current)
      deferredComputeFrameRef.current = null
    }
  }, [])

  const computeDrop = useCallback(
    (pointerY: number): Omit<HostDragState, 'draggingHostId'> | null => {
      const session = dragSessionRef.current
      const container = getContainerRef.current()
      if (!session || !container) {
        return null
      }
      if (Math.abs(pointerY - session.startY) < START_SLACK_PX) {
        return { dropIndex: null, dropIndicatorY: null }
      }
      // Promotion collapses host sections, so recompute their live geometry.
      const rects = readHostHeaderRects(container)
      if (rects.length === 0 || rects.length < orderedIdsRef.current.length) {
        return null
      }
      session.headerRects = rects
      const containerRect = container.getBoundingClientRect()
      const localY = pointerY - containerRect.top + container.scrollTop
      let insertBefore = rects.length
      for (let i = 0; i < rects.length; i++) {
        const mid = (rects[i].top + rects[i].bottom) / 2
        if (localY < mid) {
          insertBefore = i
          break
        }
      }
      const INDICATOR_GAP_PX = 4
      const rawIndicatorY =
        insertBefore >= rects.length
          ? rects.at(-1)!.bottom + INDICATOR_GAP_PX
          : Math.max(0, rects[insertBefore].top - INDICATOR_GAP_PX)
      return {
        dropIndex: insertBefore,
        dropIndicatorY: Math.max(container.scrollTop, rawIndicatorY)
      }
    },
    []
  )

  const applyDrop = useCallback((drop: Omit<HostDragState, 'draggingHostId'> | null) => {
    if (!drop) {
      return
    }
    latestDropIndexRef.current = drop.dropIndex
    setState((prev) =>
      prev.dropIndex === drop.dropIndex && prev.dropIndicatorY === drop.dropIndicatorY
        ? prev
        : { draggingHostId: dragSessionRef.current?.hostId ?? prev.draggingHostId, ...drop }
    )
  }, [])

  const scheduleDeferredDropCompute = useCallback(
    (pointerY: number) => {
      clearDeferredComputeFrame()
      deferredComputeFrameRef.current = window.requestAnimationFrame(() => {
        deferredComputeFrameRef.current = null
        applyDrop(computeDrop(pointerY))
      })
    },
    [applyDrop, clearDeferredComputeFrame, computeDrop]
  )

  const endDrag = useCallback(
    (commit: boolean, pointerY?: number) => {
      const session = dragSessionRef.current
      if (!session) {
        clearDeferredComputeFrame()
        setState(INITIAL_STATE)
        setSessionArmed(false)
        return
      }
      clearDeferredComputeFrame()
      try {
        session.handleEl.releasePointerCapture(session.pointerId)
      } catch {
        // Pointer capture may already be gone if the element unmounted.
      }
      session.preview?.remove()
      setSidebarPointerDragDocumentStyles(false)
      if (session.promoted) {
        swallowNextClickOnDragHandle(session.handleEl)
      }
      const finalIndex =
        commit && session.promoted
          ? (latestDropIndexRef.current ??
            (pointerY === undefined ? null : (computeDrop(pointerY)?.dropIndex ?? null)))
          : null
      dragSessionRef.current = null
      setState(INITIAL_STATE)
      setSessionArmed(false)
      if (finalIndex === null) {
        return
      }
      const ids = orderedIdsRef.current
      const fromIndex = ids.indexOf(session.hostId)
      if (fromIndex === -1) {
        return
      }
      const next = ids.slice()
      next.splice(fromIndex, 1)
      const insertAt = finalIndex > fromIndex ? finalIndex - 1 : finalIndex
      if (insertAt === fromIndex) {
        return
      }
      next.splice(insertAt, 0, session.hostId)
      onCommitRef.current(next)
    },
    [clearDeferredComputeFrame, computeDrop]
  )

  useEffect(() => {
    if (!sessionArmed) {
      return
    }
    return attachDragPointerWindowListeners({
      getSession: () => dragSessionRef.current,
      onMove: (session, e) => {
        if (!session.promoted) {
          const dx = e.clientX - session.startX
          const dy = e.clientY - session.startY
          if (dx * dx + dy * dy < DRAG_THRESHOLD_PX * DRAG_THRESHOLD_PX) {
            return
          }
          session.promoted = true
          const { preview, offsetX, offsetY } = createSidebarDragPreview({
            sourceRow: session.handleEl,
            pointerX: e.clientX,
            pointerY: e.clientY,
            draggedCount: 1
          })
          session.preview = preview
          session.previewOffsetX = offsetX
          session.previewOffsetY = offsetY
          setSidebarPointerDragDocumentStyles(true)
          setState({ draggingHostId: session.hostId, dropIndex: null, dropIndicatorY: null })
        }
        if (session.preview) {
          updateSidebarDragPreviewPosition({
            preview: session.preview,
            pointerX: e.clientX,
            pointerY: e.clientY,
            offsetX: session.previewOffsetX,
            offsetY: session.previewOffsetY
          })
        }
        const drop = computeDrop(e.clientY)
        if (!drop) {
          scheduleDeferredDropCompute(e.clientY)
          return
        }
        applyDrop(drop)
      },
      onEnd: (commit, e) =>
        endDrag(commit && !isOutsideDropWindow(e.clientX, e.clientY), e.clientY),
      onCancel: () => endDrag(false)
    })
  }, [applyDrop, computeDrop, endDrag, scheduleDeferredDropCompute, sessionArmed])

  const onHandlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>, hostId: ExecutionHostId) => {
      if (event.button !== 0 || isHostHeaderActionTarget(event.target, event.currentTarget)) {
        return
      }
      const container = getContainerRef.current()
      if (!container || orderedIdsRef.current.length <= 1) {
        return
      }
      const headerRects = readHostHeaderRects(container)
      dragSessionRef.current = {
        hostId,
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        aliasedPointerId: null,
        ignoredPenPointerIds: new Set(),
        headerRects,
        handleEl: event.currentTarget,
        startX: event.clientX,
        startY: event.clientY,
        promoted: false,
        preview: null,
        previewOffsetX: 0,
        previewOffsetY: 0
      }
      event.currentTarget.setPointerCapture(event.pointerId)
      setSessionArmed(true)
    },
    []
  )

  useEffect(() => {
    return () => {
      clearDeferredComputeFrame()
      dragSessionRef.current?.preview?.remove()
      setSidebarPointerDragDocumentStyles(false)
    }
  }, [clearDeferredComputeFrame])

  return { state, onHandlePointerDown }
}
