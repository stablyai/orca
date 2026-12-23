import { endWindowDrag } from '@/lib/workspace/ownership/window-drag-log'
import type { WindowDrop } from '@/lib/workspace/ownership/window-drop-answer'
import {
  requestVirtualizedScrollAnchorRecord,
  supersedeVirtualizedScrollAnchorRestore
} from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { computeProjectGroupHeaderDropPreview } from './project-group-header-drop'
import { commitProjectGroupHeaderDragDrop } from './project-group-header-drag-commit'
import {
  INITIAL_PROJECT_GROUP_DRAG_STATE,
  PROJECT_GROUP_HEADER_DRAG_THRESHOLD_PX,
  type ProjectGroupDragState,
  type ProjectGroupHeaderDragController,
  type ProjectGroupHeaderDragSession,
  type UseProjectGroupHeaderDragArgs
} from './project-group-header-drag-contract'
import {
  createProjectGroupHeaderDragSession,
  measureDragHeaderRects
} from './project-group-header-drag-start'
import { getWorktreeSidebarDragAutoscroll } from './worktree-sidebar-drag-autoscroll'
import { keepListRect } from './worktree-sidebar-pointer-drag-dom'
import { attachDragPointerWindowListeners } from './drag-pointer-listeners'
import { watchLostDragCapture } from './drag-pointer-match'
import { swallowNextClickOnDragHandle } from './header-drag-click-swallow'
import { shiftHeaderDrop } from './project-group-header-drag-preview'
import { headerScrollPoint, useHeaderDropHighlight } from './header-drop-highlight'
import { useHeaderDragBodyCursor } from './header-drag-body-cursor'

// Virtualized rows can unmount during drag; pointer events and cached model indices keep drops stable.

export function useProjectGroupHeaderDrag({
  sidebarProjectGroupHeaderIdsByBucket,
  projectGroupById,
  onCommitProjectGroupTabOrder,
  rootProjectHeaderKeys,
  onCommitRootProjectOrder,
  getScrollContainer,
  onWindowDrop,
  getWindowDropSource,
  placeDrag,
  floatingPreview = false,
  getLiftedRow
}: UseProjectGroupHeaderDragArgs): ProjectGroupHeaderDragController {
  const [state, setState] = useState<ProjectGroupDragState>(INITIAL_PROJECT_GROUP_DRAG_STATE)
  const [sessionArmed, setSessionArmed] = useState(false)
  const latestDropIndexRef = useRef<number | null>(null)
  latestDropIndexRef.current = state.dropIndex
  const sidebarProjectGroupHeaderIdsByBucketRef = useRef(sidebarProjectGroupHeaderIdsByBucket)
  sidebarProjectGroupHeaderIdsByBucketRef.current = sidebarProjectGroupHeaderIdsByBucket
  const projectGroupByIdRef = useRef(projectGroupById)
  projectGroupByIdRef.current = projectGroupById
  const onCommitProjectGroupTabOrderRef = useRef(onCommitProjectGroupTabOrder)
  onCommitProjectGroupTabOrderRef.current = onCommitProjectGroupTabOrder
  const rootDragRef = useRef({ rootProjectHeaderKeys, onCommitRootProjectOrder })
  useLayoutEffect(() => {
    rootDragRef.current = { rootProjectHeaderKeys, onCommitRootProjectOrder }
  }, [rootProjectHeaderKeys, onCommitRootProjectOrder])
  const getContainerRef = useRef(getScrollContainer)
  getContainerRef.current = getScrollContainer
  const autoscrollLastFrameTimeRef = useRef<number | null>(null)
  const autoscrollFrameIdRef = useRef<number | null>(null)

  const windowDropRef = useRef(onWindowDrop)
  const getWindowDropSourceRef = useRef(getWindowDropSource)
  const placeDragRef = useRef(placeDrag)
  useLayoutEffect(() => {
    windowDropRef.current = onWindowDrop
    getWindowDropSourceRef.current = getWindowDropSource
    placeDragRef.current = placeDrag
  }, [getWindowDropSource, onWindowDrop, placeDrag])
  const dragSessionRef = useRef<ProjectGroupHeaderDragSession | null>(null)
  const dropHighlight = useHeaderDropHighlight()
  const clickSwallowTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const refreshHeaderRects = useCallback(() => {
    const container = getContainerRef.current()
    const session = dragSessionRef.current
    if (!container || !session) {
      return
    }
    session.headerRects = measureDragHeaderRects(container, session)
  }, [])

  const computeDrop = useCallback(
    (pointerY: number): { dropIndex: number; dropIndicatorY: number } | null => {
      const session = dragSessionRef.current
      const container = getContainerRef.current()
      if (!session || !container) {
        return null
      }
      const containerRect = container.getBoundingClientRect()
      return computeProjectGroupHeaderDropPreview({
        pointerY,
        containerTop: containerRect.top,
        scrollTop: container.scrollTop,
        rects: session.headerRects,
        sidebarProjectGroupHeaderIds: session.sidebarProjectGroupHeaderIds,
        contentBottom: container.scrollHeight
      })
    },
    []
  )

  const applyDrop = useCallback(
    (groupId: string, drop: { dropIndex: number; dropIndicatorY: number } | null) => {
      latestDropIndexRef.current = drop?.dropIndex ?? null
      const session = dragSessionRef.current
      const nextState: ProjectGroupDragState = drop
        ? { draggingGroupId: groupId, ...shiftHeaderDrop(floatingPreview, session, drop) }
        : { draggingGroupId: groupId, dropIndex: null, dropIndicatorY: null }
      setState((prev) =>
        prev.draggingGroupId === nextState.draggingGroupId &&
        prev.dropIndex === nextState.dropIndex &&
        prev.dropIndicatorY === nextState.dropIndicatorY
          ? prev
          : nextState
      )
    },
    [floatingPreview]
  )

  const place = useCallback(
    (session: ProjectGroupHeaderDragSession, moved: boolean) => {
      if (placeDragRef.current?.(session.latestPoint)) {
        return
      }
      if (moved) {
        refreshHeaderRects()
      }
      applyDrop(session.groupId, computeDrop(session.latestPoint.clientY))
    },
    [applyDrop, computeDrop, refreshHeaderRects]
  )

  const cancelAutoscroll = useCallback(() => {
    if (autoscrollFrameIdRef.current !== null) {
      window.cancelAnimationFrame(autoscrollFrameIdRef.current)
      autoscrollFrameIdRef.current = null
    }
    autoscrollLastFrameTimeRef.current = null
  }, [])

  const endDrag = useCallback(
    (commit: boolean, windowDrop?: WindowDrop) => {
      dropHighlight.clear(windowDrop)
      cancelAutoscroll()
      const session = dragSessionRef.current
      if (!session) {
        setState(INITIAL_PROJECT_GROUP_DRAG_STATE)
        setSessionArmed(false)
        return
      }
      try {
        session.handleEl.releasePointerCapture(session.pointerId)
      } catch {} // Cancellation or unmount may already have released capture.
      if (session.promoted) {
        clickSwallowTimeoutRef.current = swallowNextClickOnDragHandle(session.handleEl)
      }
      const sidebarDropIndex =
        commit && session.promoted && latestDropIndexRef.current !== null
          ? latestDropIndexRef.current
          : null
      dragSessionRef.current = null
      setState(INITIAL_PROJECT_GROUP_DRAG_STATE)
      setSessionArmed(false)
      if (sidebarDropIndex === null) {
        return
      }

      commitProjectGroupHeaderDragDrop({
        session,
        sidebarDropIndex,
        onCommitRootProjectOrder: rootDragRef.current.onCommitRootProjectOrder,
        projectGroupById: projectGroupByIdRef.current,
        onCommitProjectGroupTabOrder: onCommitProjectGroupTabOrderRef.current
      })
    },
    [cancelAutoscroll, dropHighlight]
  )

  const runAutoscrollFrame = useCallback(
    function runFrame(frameTime: number) {
      autoscrollFrameIdRef.current = null
      const session = dragSessionRef.current
      const container = getContainerRef.current()
      if (!session?.promoted || !container) {
        cancelAutoscroll()
        return
      }

      const previousFrameTime = autoscrollLastFrameTimeRef.current ?? frameTime
      autoscrollLastFrameTimeRef.current = frameTime
      const containerRect = container.getBoundingClientRect()
      keepListRect(getLiftedRow?.(), containerRect)
      const autoscroll = getWorktreeSidebarDragAutoscroll({
        point: headerScrollPoint(session.latestPoint, containerRect.left),
        startY: session.startY,
        containerRect,
        scrollTop: container.scrollTop,
        scrollHeight: container.scrollHeight,
        clientHeight: container.clientHeight,
        elapsedMs: frameTime - previousFrameTime
      })
      if (autoscroll) {
        supersedeVirtualizedScrollAnchorRestore(container, autoscroll.scrollTop)
        container.scrollTop = autoscroll.scrollTop
        requestVirtualizedScrollAnchorRecord(container)
      }

      place(session, autoscroll !== null)

      autoscrollFrameIdRef.current = window.requestAnimationFrame(runFrame)
    },
    [cancelAutoscroll, getLiftedRow, place]
  )

  const ensureAutoscroll = useCallback(() => {
    if (autoscrollFrameIdRef.current !== null) {
      return
    }
    autoscrollLastFrameTimeRef.current = null
    autoscrollFrameIdRef.current = window.requestAnimationFrame(runAutoscrollFrame)
  }, [runAutoscrollFrame])

  useEffect(() => {
    if (!sessionArmed) {
      return
    }
    const detachListeners = attachDragPointerWindowListeners({
      getSession: () => dragSessionRef.current,
      onMove: (session, event) => {
        session.latestPoint = event
        if (!session.promoted) {
          const dx = event.clientX - session.startX
          const dy = event.clientY - session.startY
          if (
            dx * dx + dy * dy <
            PROJECT_GROUP_HEADER_DRAG_THRESHOLD_PX * PROJECT_GROUP_HEADER_DRAG_THRESHOLD_PX
          ) {
            return
          }
          session.promoted = true
          // Virtualization may detach headers; global listeners keep dragging alive without capture.
          if (session.handleEl.isConnected) {
            try {
              session.handleEl.setPointerCapture(session.pointerId)
            } catch {}
          }
          setState({ draggingGroupId: session.groupId, dropIndex: null, dropIndicatorY: null })
        }
        const source = getWindowDropSourceRef.current?.(session.groupId)
        if (source) {
          dropHighlight.update(event, source, floatingPreview ? getLiftedRow?.() : session)
        }
        place(session, true)
        ensureAutoscroll()
      },
      onEnd: (commit, event) => {
        const session = dragSessionRef.current
        const moved = commit && session?.promoted && windowDropRef.current?.(event, session.groupId)
        endDrag(commit && !moved, typeof moved === 'object' ? moved : undefined)
      },
      onCancel: () => endDrag(false),
      onWait: cancelAutoscroll
    })
    const stopWatchingCapture = watchLostDragCapture(
      () => dragSessionRef.current,
      () => {
        endWindowDrag('lost_capture')
        dropHighlight.clear()
      }
    )
    return () => {
      detachListeners()
      stopWatchingCapture()
      cancelAutoscroll()
      if (clickSwallowTimeoutRef.current !== null) {
        clearTimeout(clickSwallowTimeoutRef.current)
        clickSwallowTimeoutRef.current = null
      }
    }
  }, [
    cancelAutoscroll,
    dropHighlight,
    endDrag,
    ensureAutoscroll,
    floatingPreview,
    getLiftedRow,
    place,
    sessionArmed
  ])

  useHeaderDragBodyCursor(state.draggingGroupId !== null)

  const onHandlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>, groupId: string) => {
      if (dragSessionRef.current) {
        return null
      }
      const session = createProjectGroupHeaderDragSession({
        event,
        allowWindowDrop: Boolean(windowDropRef.current),
        groupId,
        rootProjectHeaderKeys: rootDragRef.current.rootProjectHeaderKeys,
        projectGroupById: projectGroupByIdRef.current,
        sidebarProjectGroupHeaderIdsByBucket: sidebarProjectGroupHeaderIdsByBucketRef.current,
        getScrollContainer: getContainerRef.current
      })
      if (!session) {
        return null
      }
      dragSessionRef.current = session
      setSessionArmed(true)
      return session
    },
    []
  )

  return { state, onHandlePointerDown, sessionRef: dragSessionRef }
}
