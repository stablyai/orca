import {
  requestVirtualizedScrollAnchorRecord,
  supersedeVirtualizedScrollAnchorRestore
} from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { commitProjectHeaderDragDrop } from './project-header-drag-commit'
import {
  refreshProjectHeaderDragRects,
  resolveProjectHeaderDrop,
  type RepoHeaderDropTarget
} from './project-header-drop-resolution'
import {
  INITIAL_REPO_DRAG_STATE,
  PROJECT_HEADER_DRAG_THRESHOLD_PX,
  type ProjectHeaderDragSession,
  type RepoDragState,
  type RepoHeaderDragController,
  type UseRepoHeaderDragArgs
} from './project-header-drag-contract'
import { createProjectHeaderDragSession } from './project-header-drag-start'
import { getWorktreeSidebarDragAutoscroll } from './worktree-sidebar-drag-autoscroll'
import { attachDragPointerWindowListeners } from './drag-pointer-listeners'
import { swallowNextClickOnDragHandle } from './header-drag-click-swallow'
import { useHeaderDragBodyCursor } from './header-drag-body-cursor'
import type { WindowDrop } from '@/lib/workspace/ownership/window-drop-answer'
import { headerScrollPoint, useHeaderDropHighlight } from './header-drop-highlight'
import { projectWindowDrop } from './sidebar-window-drop'
import type { Repo } from '../../../../../../shared/repository/repo-types'

// Virtualized rows can unmount during drag; pointer events and cached header geometry avoid stale drop targets.

export function useRepoHeaderDrag({
  canReorder,
  orderedRepoIds,
  sidebarRepoHeaderIdsByBucket,
  getLiveRepos,
  getLiveGroups,
  usesProjectGroupOrdering,
  onCommitRepoOrder,
  onCommitProjectGroupOrder,
  rootProjectHeaderKeys,
  onCommitRootProjectOrder,
  getScrollContainer
}: UseRepoHeaderDragArgs): RepoHeaderDragController {
  const [state, setState] = useState<RepoDragState>(INITIAL_REPO_DRAG_STATE)
  const [sessionArmed, setSessionArmed] = useState(false)
  const canReorderRef = useRef(canReorder)
  const orderedIdsRef = useRef(orderedRepoIds)
  orderedIdsRef.current = orderedRepoIds
  const sidebarRepoHeaderIdsByBucketRef = useRef(sidebarRepoHeaderIdsByBucket)
  sidebarRepoHeaderIdsByBucketRef.current = sidebarRepoHeaderIdsByBucket
  const usesProjectGroupOrderingRef = useRef(usesProjectGroupOrdering)
  usesProjectGroupOrderingRef.current = usesProjectGroupOrdering
  const onCommitRepoOrderRef = useRef(onCommitRepoOrder)
  onCommitRepoOrderRef.current = onCommitRepoOrder
  // Read once: callers pass a stable store reader.
  const getLiveReposRef = useRef(getLiveRepos)
  const onCommitProjectGroupOrderRef = useRef(onCommitProjectGroupOrder)
  onCommitProjectGroupOrderRef.current = onCommitProjectGroupOrder
  const rootDragRef = useRef({ rootProjectHeaderKeys, onCommitRootProjectOrder })
  useLayoutEffect(() => {
    canReorderRef.current = canReorder
    rootDragRef.current = { rootProjectHeaderKeys, onCommitRootProjectOrder }
  }, [canReorder, rootProjectHeaderKeys, onCommitRootProjectOrder])
  const getContainerRef = useRef(getScrollContainer)
  getContainerRef.current = getScrollContainer
  const autoscrollLastFrameTimeRef = useRef<number | null>(null)
  const autoscrollFrameIdRef = useRef<number | null>(null)

  const dragSessionRef = useRef<ProjectHeaderDragSession | null>(null)
  const dropHighlight = useHeaderDropHighlight()
  const clickSwallowTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const refreshHeaderRects = useCallback(() => {
    const container = getContainerRef.current()
    const session = dragSessionRef.current
    if (!container || !session) {
      return []
    }
    session.sidebarRepoHeaderIdsByBucket = sidebarRepoHeaderIdsByBucketRef.current
    if (!session.rootProjectHeaderKeys) {
      session.sidebarRepoHeaderIds =
        session.sidebarRepoHeaderIdsByBucket.get(session.bucketKey) ?? []
    }
    return refreshProjectHeaderDragRects(container, session)
  }, [])

  const computeDrop = useCallback(
    (pointerY: number): RepoHeaderDropTarget | null => {
      const session = dragSessionRef.current
      const container = getContainerRef.current()
      if (!session || !container) {
        return null
      }
      const drop = resolveProjectHeaderDrop({
        container,
        session,
        pointerY
      })
      // Headers only carry an ID. Never guess the owner when two catalogs share it.
      if (drop?.targetBucketKey.startsWith('group:') && getLiveGroups) {
        const id = drop.targetBucketKey.slice('group:'.length)
        if (getLiveGroups().filter((group) => group.id === id).length !== 1) {
          return null
        }
      }
      return drop
    },
    [getLiveGroups]
  )

  const applyDrop = useCallback((repo: Repo, drop: RepoHeaderDropTarget | null) => {
    const nextState: RepoDragState = drop
      ? {
          draggingRepoId: repo.id,
          draggingRepo: repo,
          dropIndex: drop.dropIndex,
          dropIndicatorY: drop.dropIndicatorY
        }
      : { ...INITIAL_REPO_DRAG_STATE, draggingRepoId: repo.id, draggingRepo: repo }
    setState((prev) =>
      prev.draggingRepo === nextState.draggingRepo &&
      prev.dropIndex === nextState.dropIndex &&
      prev.dropIndicatorY === nextState.dropIndicatorY
        ? prev
        : nextState
    )
  }, [])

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
        setState(INITIAL_REPO_DRAG_STATE)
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
      if (commit && session.promoted) {
        refreshHeaderRects()
      }
      const sidebarDrop =
        canReorderRef.current && commit && session.promoted
          ? computeDrop(session.latestPoint.clientY)
          : null
      dragSessionRef.current = null
      setState(INITIAL_REPO_DRAG_STATE)
      setSessionArmed(false)
      if (sidebarDrop === null) {
        return
      }

      commitProjectHeaderDragDrop({
        session,
        sidebarDropIndex: sidebarDrop.dropIndex,
        targetBucketKey: sidebarDrop.targetBucketKey,
        rootAnchor: sidebarDrop.rootAnchor,
        projectGroups: getLiveGroups?.() ?? [],
        onCommitRootProjectOrder: rootDragRef.current.onCommitRootProjectOrder,
        orderedRepoIds: orderedIdsRef.current,
        liveRepos: getLiveReposRef.current(),
        usesProjectGroupOrdering: usesProjectGroupOrderingRef.current,
        onCommitRepoOrder: onCommitRepoOrderRef.current,
        onCommitProjectGroupOrder: onCommitProjectGroupOrderRef.current
      })
    },
    [dropHighlight, cancelAutoscroll, computeDrop, refreshHeaderRects, getLiveGroups]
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
      const autoscroll = getWorktreeSidebarDragAutoscroll({
        point: headerScrollPoint(session.latestPoint),
        startY: session.startY,
        containerRect: container.getBoundingClientRect(),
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

      applyDrop(session.repo, computeDrop(session.latestPoint.clientY))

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
      onMove: (session, e) => {
        session.latestPoint = e
        if (!session.promoted) {
          const dx = e.clientX - session.startX
          const dy = e.clientY - session.startY
          if (
            dx * dx + dy * dy <
            PROJECT_HEADER_DRAG_THRESHOLD_PX * PROJECT_HEADER_DRAG_THRESHOLD_PX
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
        }
        dropHighlight.update(e, projectWindowDrop.getWindowDropSource(session.repo), session)
        if (!canReorderRef.current) {
          applyDrop(session.repo, null)
          return
        }
        refreshHeaderRects()
        applyDrop(session.repo, computeDrop(e.clientY))
        ensureAutoscroll()
      },
      onEnd: (commit, event) => {
        const session = dragSessionRef.current
        if (session && commit) {
          session.latestPoint = event
        }
        const moved =
          commit && session?.promoted && projectWindowDrop.onWindowDrop(event, session.repo)
        endDrag(commit && !moved, moved || undefined)
      },
      onCancel: () => endDrag(false),
      onWait: cancelAutoscroll
    })
    return () => {
      detachListeners()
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
    refreshHeaderRects,
    sessionArmed
  ])

  useHeaderDragBodyCursor(state.draggingRepoId !== null)

  const onHandlePointerDown = useCallback((event: React.PointerEvent<HTMLElement>, repo: Repo) => {
    const session = createProjectHeaderDragSession({
      event,
      repo,
      canReorder: canReorderRef.current,
      rootProjectHeaderKeys: rootDragRef.current.rootProjectHeaderKeys,
      sidebarRepoHeaderIdsByBucket: sidebarRepoHeaderIdsByBucketRef.current,
      usesProjectGrouping: usesProjectGroupOrderingRef.current,
      getScrollContainer: getContainerRef.current
    })
    if (!session) {
      return
    }
    dragSessionRef.current = session
    setSessionArmed(true)
  }, [])

  return { state, onHandlePointerDown }
}
