import { useCallback, useRef, type RefObject } from 'react'
import type { SidebarDragPreview } from '@/lib/dom/worktree-sidebar-pointer-drag-dom'
import { reachesWindowEdge } from '@/lib/workspace/ownership/floating-drag-row'
import { useWindowDropHighlightTracker } from '@/lib/workspace/ownership/window-drop'
import type { PointerCoordinates } from './tab-drag-pointer-constraints'
import { clearTabSpot, endTabSpot, followTabSpot, workspaceListAt } from './tab-spot-tracker'
import { isHeldWorkspaceOpen, keepHeldWorkspace } from './workspace-hold-preview'
import type { HoveredTabSpot } from './tab-workspace-spot'
import {
  moveTabToWorkspace,
  sayOtherHost,
  workspaceTabCanLeave
} from '@/lib/workspace/tab-moves/move-tab-to-workspace'
import { isTabDragData, type TabDragItemData } from './tab-drag-data'
import { dropTabOutsideWindow, tabDropHighlightSource } from './tab-window-drop'

/** The overlay's own inline box says where the tab was picked up, so nothing is measured. */
function liftTab(
  preview: HTMLElement | null,
  start: PointerCoordinates
): SidebarDragPreview | undefined {
  const box = preview?.parentElement?.style
  if (!preview || !box) {
    return undefined
  }
  const [left, top, width, height] = [box.left, box.top, box.width, box.height].map(parseFloat)
  return { preview, offsetX: start.x - left, offsetY: start.y - top, left, width, height, scale: 1 }
}

type CarriedTab = { box: HTMLElement; move: (x: number, y: number) => void }

/** The drag's own floating copy hides with the workspace it came from, so another is carried on. */
function carryTab({ preview, offsetX, offsetY }: SidebarDragPreview): CarriedTab | null {
  const box = preview.parentElement?.cloneNode(true)
  if (!(box instanceof HTMLElement)) {
    return null
  }
  Object.assign(box.style, { left: '0', top: '0', zIndex: '10002', pointerEvents: 'none' })
  box.setAttribute('aria-hidden', 'true')
  document.body.append(box)
  return {
    box,
    move: (x, y) => {
      box.style.transform = `translate3d(${x - offsetX}px, ${y - offsetY}px, 0)`
    }
  }
}

/** Follows a dragged tab out of the window: its floating copy, and the outline on the window under it. */
export function useTabWindowDrag(): {
  setTabPreviewNode: (node: HTMLDivElement | null) => void
  /** A release now would move the tab to another window or workspace. */
  isTabOutsideRef: RefObject<boolean>
  followTab: (event: PointerEvent, data: unknown, start: PointerCoordinates) => void
  /** True when the release was outside; the floating copy then waits there until the move is answered. */
  dropTab: (event: PointerEvent, data: unknown) => boolean
  endTabFollow: () => void
} {
  const tracker = useWindowDropHighlightTracker()
  const previewRef = useRef<HTMLDivElement | null>(null)
  const liftedRef = useRef<SidebarDragPreview | undefined>(undefined)
  // Read once a drag: a resize cancels it. Null where there are no other windows to drop on.
  const viewportRef = useRef<{ width: number; height: number } | null | undefined>(undefined)
  const isTabOutsideRef = useRef(false)
  const spotRef = useRef<HoveredTabSpot | null>(null)
  const reachedEdgeRef = useRef(false)
  const carriedRef = useRef<CarriedTab | null>(null)
  const draggedRef = useRef<TabDragItemData | null>(null)
  /** dnd-kit forgets the tab once its workspace is hidden. */
  const draggedTab = useCallback((live: unknown): unknown => {
    if (isTabDragData(live)) {
      draggedRef.current = live
      return live
    }
    return isHeldWorkspaceOpen() ? draggedRef.current : live
  }, [])
  const setTabPreviewNode = useCallback((node: HTMLDivElement | null): void => {
    previewRef.current = node
  }, [])
  const endTabFollow = useCallback((): void => {
    liftedRef.current = undefined
    viewportRef.current = undefined
    isTabOutsideRef.current = false
    spotRef.current = null
    draggedRef.current = null
    carriedRef.current?.box.remove()
    carriedRef.current = null
    endTabSpot()
    reachedEdgeRef.current = false
    tracker.clear()
  }, [tracker])
  const followTab = useCallback(
    (event: PointerEvent, live: unknown, start: PointerCoordinates): void => {
      const data = draggedTab(live)
      if (viewportRef.current === undefined) {
        viewportRef.current = window.api?.ownership?.dropTarget
          ? { width: window.innerWidth, height: window.innerHeight }
          : null
      }
      const viewport = viewportRef.current
      const { clientX: x, clientY: y } = event
      const outside =
        viewport !== null &&
        event.pointerType !== 'touch' &&
        !(x >= 0 && y >= 0 && x < viewport.width && y < viewport.height)
      const lifted = liftedRef.current ?? liftTab(previewRef.current, start)
      liftedRef.current = lifted
      const from = isTabDragData(data)
        ? workspaceTabCanLeave(data.worktreeId, data.unifiedTabId)
        : null
      if (outside || !from) {
        spotRef.current = null
        clearTabSpot()
      } else {
        spotRef.current = followTabSpot(x, y, from, () => {
          if (lifted && !carriedRef.current) {
            carriedRef.current = carryTab(lifted)
            carriedRef.current?.move(x, y)
          }
        })
      }
      const away = isHeldWorkspaceOpen()
      if (carriedRef.current) {
        carriedRef.current.box.hidden = !away
        carriedRef.current.move(x, y)
      }
      // Its own strips and panes show no drop place while another workspace would take it.
      isTabOutsideRef.current =
        outside || away || spotRef.current !== null || workspaceListAt(x, y) !== null
      // A tab well inside reorders and splits as always, at no extra cost.
      if (
        !outside &&
        !reachedEdgeRef.current &&
        !(viewport && lifted && reachesWindowEdge(event, lifted, viewport))
      ) {
        return
      }
      reachedEdgeRef.current = true
      if (!isTabDragData(data)) {
        // The tab was closed while it was dragged.
        endTabFollow()
        return
      }
      tracker.update(event, outside ? tabDropHighlightSource(data) : null, lifted)
    },
    [draggedTab, endTabFollow, tracker]
  )
  const dropTab = useCallback(
    (event: PointerEvent, live: unknown): boolean => {
      const data = draggedTab(live)
      const from =
        spotRef.current && isTabDragData(data)
          ? workspaceTabCanLeave(data.worktreeId, data.unifiedTabId)
          : null
      // The list can scroll under a resting pointer, so the last move's answer may be old.
      const hovered = from ? followTabSpot(event.clientX, event.clientY, from) : spotRef.current
      if (hovered && isTabDragData(data)) {
        const { spot } = hovered
        if (spot?.opening) {
          return true
        }
        if (spot) {
          const goBack = keepHeldWorkspace()
          void moveTabToWorkspace(data.worktreeId, data.unifiedTabId, spot, false).then((moved) => {
            if (!moved) {
              goBack()
            }
          })
        } else {
          sayOtherHost()
        }
        return true
      }
      const drop = dropTabOutsideWindow(event, data)
      if (drop) {
        tracker.clear(drop)
      }
      // Beside any place it goes back, not to the nearest spot in its own strip.
      return (
        drop !== false ||
        isHeldWorkspaceOpen() ||
        workspaceListAt(event.clientX, event.clientY) !== null
      )
    },
    [draggedTab, tracker]
  )
  return { setTabPreviewNode, isTabOutsideRef, followTab, dropTab, endTabFollow }
}
