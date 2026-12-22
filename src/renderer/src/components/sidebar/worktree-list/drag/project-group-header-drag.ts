import {
  requestVirtualizedScrollAnchorRecord,
  supersedeVirtualizedScrollAnchorRestore
} from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import { measureRootProjectHeaderDragRects } from './root-project-header-drop'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import {
  computeProjectGroupHeaderDropPreview,
  measureProjectGroupHeaderDragRects
} from './project-group-header-drop'
import { commitProjectGroupHeaderDragDrop } from './project-group-header-drag-commit'
import {
  INITIAL_PROJECT_GROUP_DRAG_STATE,
  PROJECT_GROUP_HEADER_DRAG_THRESHOLD_PX,
  type ProjectGroupDragState,
  type ProjectGroupHeaderDragController,
  type ProjectGroupHeaderDragSession,
  type UseProjectGroupHeaderDragArgs
} from './project-group-header-drag-contract'
import { createProjectGroupHeaderDragSession } from './project-group-header-drag-start'
import { getWorktreeSidebarDragAutoscroll } from './worktree-sidebar-drag-autoscroll'
import { keepListRect } from './worktree-sidebar-pointer-drag-dom'
import { hasPointerBeenReleased } from './header-drag-pointer-release'
import { attachDragPointerWindowListeners, watchLostDragCapture } from './drag-pointer-match'
import { swallowNextClickOnDragHandle } from './header-drag-click-swallow'
import { shiftHeaderDrop } from './project-group-header-drag-preview'
import { useWindowDropHighlightTracker } from '@/lib/workspace/ownership/window-drop'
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
  useLayoutEffect(() => {
    windowDropRef.current = onWindowDrop
    getWindowDropSourceRef.current = getWindowDropSource
  }, [getWindowDropSource, onWindowDrop])
  const dragSessionRef = useRef<ProjectGroupHeaderDragSession | null>(null)
  const dropHighlight = useWindowDropHighlightTracker()
  const clickSwallowTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const refreshHeaderRects = useCallback(() => {
    const container = getContainerRef.current()
    const session = dragSessionRef.current
    if (!container || !session) {
      return []
    }
    const rects = session.rootProjectHeaderKeys
      ? measureRootProjectHeaderDragRects(
          container,
          session.rootProjectHeaderKeys,
          session.rootProjectHeaderHostId
        ).map((rect) => ({
          ...rect,
          groupId: rect.key
        }))
      : measureProjectGroupHeaderDragRects(container, session.bucketKey)
    session.headerRects = rects
    return rects
  }, [])

  const computeDrop = useCallback(
    (pointerY: number): { dropIndex: number; dropIndicatorY: number } | null => {
      const session = dragSessionRef.current
      const container = getContainerRef.current()
      if (!session || !container) {
        return null
      }
      const containerRect = container.getBoundingClientRect()
      keepListRect(getLiftedRow?.(), containerRect)
      return computeProjectGroupHeaderDropPreview({
        pointerY,
        containerTop: containerRect.top,
        scrollTop: container.scrollTop,
        rects: session.headerRects,
        sidebarProjectGroupHeaderIds: session.sidebarProjectGroupHeaderIds,
        contentBottom: container.scrollHeight
      })
    },
    [getLiftedRow]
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

  const cancelAutoscroll = useCallback(() => {
    if (autoscrollFrameIdRef.current !== null) {
      window.cancelAnimationFrame(autoscrollFrameIdRef.current)
      autoscrollFrameIdRef.current = null
    }
    autoscrollLastFrameTimeRef.current = null
  }, [])

  const endDrag = useCallback(
    (commit: boolean) => {
      dropHighlight.clear()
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
      const autoscroll = getWorktreeSidebarDragAutoscroll({
        point: { clientX: containerRect.left, clientY: session.latestPointerY },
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
        refreshHeaderRects()
      }

      applyDrop(session.groupId, computeDrop(session.latestPointerY))

      autoscrollFrameIdRef.current = window.requestAnimationFrame(runFrame)
    },
    [applyDrop, cancelAutoscroll, computeDrop, refreshHeaderRects]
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
        if (hasPointerBeenReleased(event)) {
          endDrag(false)
          return
        }
        session.latestPointerY = event.clientY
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
          refreshHeaderRects()
          setState({ draggingGroupId: session.groupId, dropIndex: null, dropIndicatorY: null })
        }
        const source = getWindowDropSourceRef.current?.(session.groupId)
        if (source) {
          dropHighlight.update(event, source, getLiftedRow?.())
        }
        refreshHeaderRects()
        applyDrop(session.groupId, computeDrop(event.clientY))
        ensureAutoscroll()
      },
      onEnd: (commit, event) => {
        const session = dragSessionRef.current
        const moved = commit && session?.promoted && windowDropRef.current?.(event, session.groupId)
        endDrag(commit && !moved)
      },
      onCancel: () => endDrag(false)
    })
    const stopWatchingCapture = watchLostDragCapture(
      () => dragSessionRef.current,
      dropHighlight.clear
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
    applyDrop,
    cancelAutoscroll,
    computeDrop,
    dropHighlight,
    endDrag,
    ensureAutoscroll,
    getLiftedRow,
    refreshHeaderRects,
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
