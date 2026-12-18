import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent
} from 'react'
import { PROJECT_GROUP_HEADER_DRAG_THRESHOLD_PX } from '@/components/sidebar/worktree-list/drag/project-group-header-drag-contract'
import {
  createSidebarDragPreview,
  updateSidebarDragPreviewPosition
} from '@/components/sidebar/worktree-list/drag/worktree-sidebar-pointer-drag-dom'
import { hasPointerBeenReleased } from '@/components/sidebar/worktree-list/drag/header-drag-pointer-release'
import { swallowNextClickOnDragHandle } from '@/components/sidebar/worktree-list/drag/header-drag-click-swallow'
import {
  assignEntryToBotSidebarTab,
  findTabDropTarget,
  isInteractiveDragTarget
} from './bot-sidebar-tab-drop-target'

type TabOnlyDragSession = {
  entryId: string
  pointerId: number
  startX: number
  startY: number
  sourceRow: HTMLElement
  promoted: boolean
  preview: ReturnType<typeof createSidebarDragPreview> | null
  stopListeners: () => void
}

export type BotSidebarTabDropController = {
  /** Custom tab currently hovered during a row drag, for visual drop feedback. */
  dropTargetTabId: string | null
  /** Entry currently being dragged in non-manual sort mode (for hiding original row). */
  tabOnlyDraggingId: string | null
  /** Pointer down handler for rows when manual reorder is off but custom tabs exist. */
  onTabOnlyPointerDown: (event: ReactPointerEvent<HTMLElement>, entryId: string) => void
}

/** Lets any bot or group row drop onto a custom tab, both during manual reorder and in sorted views. */
export function useBotSidebarTabDrop({
  manualDraggingId,
  hasCustomTabs,
  enabled,
  tabDropCommitRef,
  resolveEntryName
}: {
  manualDraggingId: string | null
  hasCustomTabs: boolean
  enabled: boolean
  tabDropCommitRef: React.RefObject<((event: PointerEvent, entryId: string) => boolean) | null>
  resolveEntryName: (entryId: string) => string | null
}): BotSidebarTabDropController {
  const [dropTargetTabId, setDropTargetTabId] = useState<string | null>(null)
  const [tabOnlyDraggingId, setTabOnlyDraggingId] = useState<string | null>(null)
  const hoveredTabRef = useRef<string | null>(null)
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null)
  const tabOnlySessionRef = useRef<TabOnlyDragSession | null>(null)
  const resolveEntryNameRef = useRef(resolveEntryName)
  useLayoutEffect(() => {
    resolveEntryNameRef.current = resolveEntryName
  })

  const setHoveredTab = useCallback((next: string | null) => {
    if (hoveredTabRef.current !== next) {
      hoveredTabRef.current = next
      setDropTargetTabId(next)
    }
  }, [])

  const assignEntryToTab = useCallback((entryId: string, tabId: string) => {
    assignEntryToBotSidebarTab(entryId, tabId, resolveEntryNameRef.current(entryId))
  }, [])

  const commitManualTabDrop = useCallback(
    (event: PointerEvent, entryId: string): boolean => {
      lastPointerRef.current = null
      setHoveredTab(null)
      if (!hasCustomTabs || !enabled) {
        return false
      }
      // Use the release coordinates directly so scrolling a tab away under a stationary pointer cannot assign to it.
      const targetTab = findTabDropTarget(event.clientX, event.clientY)
      if (!targetTab) {
        return false
      }
      assignEntryToTab(entryId, targetTab)
      return true
    },
    [hasCustomTabs, enabled, assignEntryToTab, setHoveredTab]
  )

  useLayoutEffect(() => {
    tabDropCommitRef.current = commitManualTabDrop
    return () => {
      if (tabDropCommitRef.current === commitManualTabDrop) {
        tabDropCommitRef.current = null
      }
    }
  }, [tabDropCommitRef, commitManualTabDrop])

  // Track hovered custom tab during manual reorder drags (and re-check when the tab strip scrolls).
  useEffect(() => {
    if (!manualDraggingId || !hasCustomTabs || !enabled) {
      lastPointerRef.current = null
      setHoveredTab(null)
      return
    }
    const onMove = (event: PointerEvent): void => {
      lastPointerRef.current = { x: event.clientX, y: event.clientY }
      setHoveredTab(findTabDropTarget(event.clientX, event.clientY))
    }
    const onScroll = (): void => {
      const pointer = lastPointerRef.current
      if (pointer) {
        setHoveredTab(findTabDropTarget(pointer.x, pointer.y))
      }
    }
    const onCancel = (): void => {
      lastPointerRef.current = null
      setHoveredTab(null)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('pointercancel', onCancel, true)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('pointercancel', onCancel, true)
      lastPointerRef.current = null
      setHoveredTab(null)
    }
  }, [manualDraggingId, hasCustomTabs, enabled, setHoveredTab])

  const cleanupTabOnlySession = useCallback(
    (commit: boolean, pointer?: { x: number; y: number }) => {
      const session = tabOnlySessionRef.current
      if (!session) {
        return
      }
      tabOnlySessionRef.current = null
      lastPointerRef.current = null
      session.stopListeners()
      session.preview?.preview.remove()
      if (session.promoted) {
        swallowNextClickOnDragHandle(session.sourceRow)
        if (commit && pointer) {
          const targetTab = findTabDropTarget(pointer.x, pointer.y)
          if (targetTab) {
            assignEntryToTab(session.entryId, targetTab)
          }
        }
      }
      setTabOnlyDraggingId(null)
      setHoveredTab(null)
    },
    [assignEntryToTab, setHoveredTab]
  )

  useEffect(() => () => cleanupTabOnlySession(false), [cleanupTabOnlySession])

  const onTabOnlyPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>, entryId: string) => {
      if (
        !hasCustomTabs ||
        !enabled ||
        event.button !== 0 ||
        isInteractiveDragTarget(event.target)
      ) {
        return
      }
      cleanupTabOnlySession(false)
      const session: TabOnlyDragSession = {
        entryId,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        sourceRow: event.currentTarget,
        promoted: false,
        preview: null,
        stopListeners: () => {}
      }
      tabOnlySessionRef.current = session

      const stopListeners = (): void => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('scroll', onScroll, true)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onCancel)
        window.removeEventListener('keydown', onKeyDown)
        window.removeEventListener('blur', onBlur)
      }
      const onScroll = (): void => {
        if (tabOnlySessionRef.current !== session || !session.promoted) {
          return
        }
        const pointer = lastPointerRef.current
        if (pointer) {
          setHoveredTab(findTabDropTarget(pointer.x, pointer.y))
        }
      }
      const onMove = (move: PointerEvent): void => {
        if (move.pointerId !== session.pointerId || tabOnlySessionRef.current !== session) {
          return
        }
        if (hasPointerBeenReleased(move)) {
          stopListeners()
          cleanupTabOnlySession(false)
          return
        }
        lastPointerRef.current = { x: move.clientX, y: move.clientY }
        if (!session.promoted) {
          const dx = move.clientX - session.startX
          const dy = move.clientY - session.startY
          if (
            dx * dx + dy * dy <
            PROJECT_GROUP_HEADER_DRAG_THRESHOLD_PX * PROJECT_GROUP_HEADER_DRAG_THRESHOLD_PX
          ) {
            return
          }
          session.promoted = true
          session.preview = createSidebarDragPreview({
            sourceRow: session.sourceRow,
            pointerX: move.clientX,
            pointerY: move.clientY,
            draggedCount: 1
          })
          setTabOnlyDraggingId(session.entryId)
        }
        if (session.preview) {
          updateSidebarDragPreviewPosition({
            ...session.preview,
            pointerX: move.clientX,
            pointerY: move.clientY
          })
        }
        setHoveredTab(findTabDropTarget(move.clientX, move.clientY))
      }
      const onUp = (up: PointerEvent): void => {
        if (up.pointerId !== session.pointerId || tabOnlySessionRef.current !== session) {
          return
        }
        stopListeners()
        cleanupTabOnlySession(true, { x: up.clientX, y: up.clientY })
      }
      const onCancel = (cancel: PointerEvent): void => {
        if (cancel.pointerId !== session.pointerId || tabOnlySessionRef.current !== session) {
          return
        }
        stopListeners()
        cleanupTabOnlySession(false)
      }
      const onKeyDown = (keyEvent: KeyboardEvent): void => {
        if (keyEvent.key === 'Escape' && tabOnlySessionRef.current === session) {
          stopListeners()
          cleanupTabOnlySession(false)
        }
      }
      const onBlur = (): void => {
        if (tabOnlySessionRef.current === session) {
          stopListeners()
          cleanupTabOnlySession(false)
        }
      }
      session.stopListeners = stopListeners
      window.addEventListener('pointermove', onMove)
      window.addEventListener('scroll', onScroll, true)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onCancel)
      window.addEventListener('keydown', onKeyDown)
      window.addEventListener('blur', onBlur)
    },
    [hasCustomTabs, enabled, cleanupTabOnlySession, setHoveredTab]
  )

  return {
    dropTargetTabId,
    tabOnlyDraggingId,
    onTabOnlyPointerDown
  }
}
