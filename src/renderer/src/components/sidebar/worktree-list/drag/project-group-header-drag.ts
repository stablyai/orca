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
import {
  getWorktreeSidebarDragAutoscroll,
  type WorktreeSidebarDragPoint
} from './worktree-sidebar-drag-autoscroll'
import { hasPointerBeenReleased } from './header-drag-pointer-release'
import { swallowNextClickOnDragHandle } from './header-drag-click-swallow'
import { shiftHeaderDrop } from './project-group-header-drag-preview'
import { useHeaderDragBodyCursor } from './header-drag-body-cursor'

// Virtualized rows can unmount during drag; pointer events and cached model indices keep drops stable.

export function useProjectGroupHeaderDrag({
  sidebarProjectGroupHeaderIdsByBucket,
  projectGroupById,
  onCommitProjectGroupTabOrder,
  rootProjectHeaderKeys,
  onCommitRootProjectOrder,
  getScrollContainer,
  floatingPreview = false,
  allowSingleItemDrag = false,
  targetDrop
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
  const targetDropRef = useRef(targetDrop)
  const rootDragRef = useRef({ rootProjectHeaderKeys, onCommitRootProjectOrder })
  useLayoutEffect(() => {
    targetDropRef.current = targetDrop
    rootDragRef.current = { rootProjectHeaderKeys, onCommitRootProjectOrder }
  }, [rootProjectHeaderKeys, onCommitRootProjectOrder, targetDrop])
  const getContainerRef = useRef(getScrollContainer)
  getContainerRef.current = getScrollContainer
  const autoscrollLastFrameTimeRef = useRef<number | null>(null)
  const autoscrollFrameIdRef = useRef<number | null>(null)

  const dragSessionRef = useRef<ProjectGroupHeaderDragSession | null>(null)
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
    (session: ProjectGroupHeaderDragSession) => {
      const target = targetDropRef.current?.resolve(session, session.point)
      const drop = target ? null : computeDrop(session.point.clientY)
      latestDropIndexRef.current = drop?.dropIndex ?? null
      const nextState: ProjectGroupDragState = {
        draggingGroupId: session.groupId,
        ...(drop
          ? shiftHeaderDrop(floatingPreview, session, drop)
          : { dropIndex: null, dropIndicatorY: null }),
        ...(target && !target.disabled && { dropTargetId: target.id })
      }
      setState((prev) =>
        prev.draggingGroupId === nextState.draggingGroupId &&
        prev.dropIndex === nextState.dropIndex &&
        prev.dropIndicatorY === nextState.dropIndicatorY &&
        prev.dropTargetId === nextState.dropTargetId
          ? prev
          : nextState
      )
    },
    [computeDrop, floatingPreview]
  )

  const cancelAutoscroll = useCallback(() => {
    if (autoscrollFrameIdRef.current !== null) {
      window.cancelAnimationFrame(autoscrollFrameIdRef.current)
      autoscrollFrameIdRef.current = null
    }
    autoscrollLastFrameTimeRef.current = null
  }, [])

  const endDrag = useCallback(
    (point?: WorktreeSidebarDragPoint) => {
      cancelAutoscroll()
      const session = dragSessionRef.current
      if (!session) {
        setState(INITIAL_PROJECT_GROUP_DRAG_STATE)
        setSessionArmed(false)
        return
      }
      try {
        session.handleEl.releasePointerCapture(session.pointerId)
      } catch {
        // Pointer cancellation or unmount may already have released capture.
      }
      if (session.promoted) {
        clickSwallowTimeoutRef.current = swallowNextClickOnDragHandle(session.handleEl)
      }
      const targetDrop = targetDropRef.current
      const target = point && session.promoted ? targetDrop?.resolve(session, point) : null
      const sidebarDropIndex =
        point && session.promoted && !target
          ? targetDrop
            ? (computeDrop(point.clientY)?.dropIndex ?? null)
            : latestDropIndexRef.current
          : null
      dragSessionRef.current = null
      setState(INITIAL_PROJECT_GROUP_DRAG_STATE)
      setSessionArmed(false)
      if (target && !target.disabled) {
        targetDrop?.commit(session, target.id)
      }
      if (sidebarDropIndex !== null) {
        commitProjectGroupHeaderDragDrop({
          session,
          sidebarDropIndex,
          onCommitRootProjectOrder: rootDragRef.current.onCommitRootProjectOrder,
          projectGroupById: projectGroupByIdRef.current,
          onCommitProjectGroupTabOrder: onCommitProjectGroupTabOrderRef.current
        })
      }
    },
    [cancelAutoscroll, computeDrop]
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
        point: { clientX: containerRect.left, clientY: session.point.clientY },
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

      applyDrop(session)

      autoscrollFrameIdRef.current = window.requestAnimationFrame(runFrame)
    },
    [applyDrop, cancelAutoscroll, refreshHeaderRects]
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
    const onPointerMove = (event: PointerEvent): void => {
      const session = dragSessionRef.current
      if (!session || event.pointerId !== session.pointerId) {
        return
      }
      if (hasPointerBeenReleased(event)) {
        endDrag()
        return
      }
      session.point = { clientX: event.clientX, clientY: event.clientY }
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
      refreshHeaderRects()
      applyDrop(session)
      ensureAutoscroll()
    }
    const onPointerUp = (event: PointerEvent): void => {
      if (event.pointerId === dragSessionRef.current?.pointerId) {
        endDrag(event)
      }
    }
    const onPointerCancel = (event: PointerEvent): void => {
      if (event.pointerId === dragSessionRef.current?.pointerId) {
        endDrag()
      }
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        endDrag()
      }
    }
    const onBlur = (): void => endDrag()

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', onBlur)
      cancelAutoscroll()
      if (clickSwallowTimeoutRef.current !== null) {
        clearTimeout(clickSwallowTimeoutRef.current)
        clickSwallowTimeoutRef.current = null
      }
    }
  }, [applyDrop, cancelAutoscroll, endDrag, ensureAutoscroll, refreshHeaderRects, sessionArmed])

  useHeaderDragBodyCursor(state.draggingGroupId !== null)

  const onHandlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>, groupId: string) => {
      const session = createProjectGroupHeaderDragSession({
        event,
        groupId,
        rootProjectHeaderKeys: rootDragRef.current.rootProjectHeaderKeys,
        projectGroupById: projectGroupByIdRef.current,
        sidebarProjectGroupHeaderIdsByBucket: sidebarProjectGroupHeaderIdsByBucketRef.current,
        getScrollContainer: getContainerRef.current,
        allowSingleItemDrag
      })
      if (!session) {
        return
      }
      dragSessionRef.current = session
      setSessionArmed(true)
    },
    [allowSingleItemDrag]
  )

  return { state, onHandlePointerDown }
}
