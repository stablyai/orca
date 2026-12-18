import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { hasPointerBeenReleased } from '@/components/sidebar/worktree-list/drag/header-drag-pointer-release'
import { useHeaderDragBodyCursor } from '@/components/sidebar/worktree-list/drag/header-drag-body-cursor'
import {
  createSidebarDragPreview,
  updateSidebarDragPreviewPosition
} from '@/components/sidebar/worktree-list/drag/worktree-sidebar-pointer-drag-dom'

const TAB_REORDER_THRESHOLD_PX = 6
const EDGE_SCROLL_ZONE_PX = 28
const EDGE_SCROLL_MAX_PX_PER_FRAME = 7

type DropMeasurement = {
  slotIndex: number
  toIndex: number | null
  indicatorX: number | null
}

function measureHorizontalTabDrop(
  bar: HTMLElement,
  clientX: number,
  fromIndex: number
): DropMeasurement | null {
  const nodes = [...bar.querySelectorAll<HTMLElement>('[data-bot-sidebar-tab-id]')]
  if (nodes.length <= 1) {
    return null
  }
  const barRect = bar.getBoundingClientRect()
  const rects = nodes.map((node) => node.getBoundingClientRect())

  let slotIndex = rects.length
  for (let index = 0; index < rects.length; index += 1) {
    const rect = rects[index]!
    if (clientX < rect.left + rect.width / 2) {
      slotIndex = index
      break
    }
  }

  // Dropping immediately before or after the tab's own slot is a no-op.
  if (slotIndex === fromIndex || slotIndex === fromIndex + 1) {
    return { slotIndex, toIndex: null, indicatorX: null }
  }

  const toIndex = slotIndex < fromIndex ? slotIndex : slotIndex - 1
  let rawX: number
  if (slotIndex === 0) {
    rawX = rects[0]!.left - barRect.left + bar.scrollLeft - 1
  } else if (slotIndex === rects.length) {
    rawX = rects.at(-1)!.right - barRect.left + bar.scrollLeft + 1
  } else {
    rawX =
      (rects[slotIndex - 1]!.right + rects[slotIndex]!.left) / 2 - barRect.left + bar.scrollLeft
  }
  return { slotIndex, toIndex, indicatorX: Math.max(2, Math.round(rawX)) }
}

/** Horizontal pointer drag-to-reorder with floating preview, vertical drop line, and edge autoscroll. */
export function useBotSidebarTabReorder({
  barRef,
  tabCount,
  disabled,
  onReorderTab,
  onScrollSync
}: {
  barRef: RefObject<HTMLDivElement | null>
  tabCount: number
  disabled: boolean
  onReorderTab: (tabId: string, toIndex: number) => void
  onScrollSync: () => void
}) {
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null)
  const [dropIndicatorX, setDropIndicatorX] = useState<number | null>(null)
  const suppressNextClickRef = useRef<string | null>(null)
  const cancelActiveRef = useRef<(() => void) | null>(null)
  const tabCountRef = useRef(tabCount)
  const onReorderRef = useRef(onReorderTab)
  const onScrollSyncRef = useRef(onScrollSync)
  useLayoutEffect(() => {
    tabCountRef.current = tabCount
    onReorderRef.current = onReorderTab
    onScrollSyncRef.current = onScrollSync
  })

  useHeaderDragBodyCursor(draggingTabId !== null)

  useEffect(() => () => cancelActiveRef.current?.(), [])

  const startTabReorder = useCallback(
    (event: React.PointerEvent<HTMLButtonElement>, tabId: string, fromIndex: number) => {
      if (event.button !== 0 || tabCountRef.current <= 1 || disabled) {
        return
      }
      cancelActiveRef.current?.()
      const startX = event.clientX
      const pointerId = event.pointerId
      const sourceEl = event.currentTarget
      let promoted = false
      let latestPointerX = event.clientX
      let latestToIndex: number | null = null
      let preview: ReturnType<typeof createSidebarDragPreview> | null = null
      let autoscrollFrame: number | null = null

      const stopAutoscroll = (): void => {
        if (autoscrollFrame !== null) {
          window.cancelAnimationFrame(autoscrollFrame)
          autoscrollFrame = null
        }
      }

      const updateDrop = (clientX: number): void => {
        const bar = barRef.current
        if (!bar) {
          return
        }
        const drop = measureHorizontalTabDrop(bar, clientX, fromIndex)
        latestToIndex = drop?.toIndex ?? null
        setDropIndicatorX(drop?.indicatorX ?? null)
      }

      const tickAutoscroll = (): void => {
        autoscrollFrame = null
        const bar = barRef.current
        if (!promoted || !bar) {
          return
        }
        const barRect = bar.getBoundingClientRect()
        let delta = 0
        if (latestPointerX < barRect.left + EDGE_SCROLL_ZONE_PX && bar.scrollLeft > 0) {
          const ratio = Math.min(
            1,
            (barRect.left + EDGE_SCROLL_ZONE_PX - latestPointerX) / EDGE_SCROLL_ZONE_PX
          )
          delta = -Math.ceil(ratio * EDGE_SCROLL_MAX_PX_PER_FRAME)
        } else if (
          latestPointerX > barRect.right - EDGE_SCROLL_ZONE_PX &&
          bar.scrollLeft + bar.clientWidth < bar.scrollWidth
        ) {
          const ratio = Math.min(
            1,
            (latestPointerX - (barRect.right - EDGE_SCROLL_ZONE_PX)) / EDGE_SCROLL_ZONE_PX
          )
          delta = Math.ceil(ratio * EDGE_SCROLL_MAX_PX_PER_FRAME)
        }
        if (delta !== 0) {
          bar.scrollLeft += delta
          onScrollSyncRef.current()
          updateDrop(latestPointerX)
          autoscrollFrame = window.requestAnimationFrame(tickAutoscroll)
        }
      }

      const ensureAutoscroll = (): void => {
        if (autoscrollFrame === null) {
          autoscrollFrame = window.requestAnimationFrame(tickAutoscroll)
        }
      }

      const stop = (): void => {
        stopAutoscroll()
        preview?.preview.remove()
        preview = null
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onCancel)
        window.removeEventListener('keydown', onKeyDown)
        window.removeEventListener('blur', onBlur)
        if (cancelActiveRef.current === cancel) {
          cancelActiveRef.current = null
        }
      }

      const finish = (commit: boolean): void => {
        stop()
        if (promoted) {
          suppressNextClickRef.current = tabId
          window.setTimeout(() => {
            if (suppressNextClickRef.current === tabId) {
              suppressNextClickRef.current = null
            }
          }, 0)
          if (commit && latestToIndex !== null && latestToIndex !== fromIndex) {
            onReorderRef.current(tabId, latestToIndex)
          }
        }
        setDraggingTabId(null)
        setDropIndicatorX(null)
      }

      const cancel = (): void => finish(false)
      cancelActiveRef.current = cancel

      const onMove = (move: PointerEvent): void => {
        if (move.pointerId !== pointerId) {
          return
        }
        if (hasPointerBeenReleased(move)) {
          finish(false)
          return
        }
        latestPointerX = move.clientX
        if (!promoted) {
          if (Math.abs(move.clientX - startX) < TAB_REORDER_THRESHOLD_PX) {
            return
          }
          promoted = true
          preview = createSidebarDragPreview({
            sourceRow: sourceEl,
            pointerX: move.clientX,
            pointerY: move.clientY,
            draggedCount: 1
          })
          setDraggingTabId(tabId)
        }
        if (preview) {
          updateSidebarDragPreviewPosition({
            ...preview,
            pointerX: move.clientX,
            pointerY: move.clientY
          })
        }
        updateDrop(move.clientX)
        ensureAutoscroll()
      }

      const onUp = (up: PointerEvent): void => {
        if (up.pointerId === pointerId) {
          finish(true)
        }
      }
      const onCancel = (cancelEvent: PointerEvent): void => {
        if (cancelEvent.pointerId === pointerId) {
          finish(false)
        }
      }
      const onKeyDown = (keyEvent: KeyboardEvent): void => {
        if (keyEvent.key === 'Escape') {
          finish(false)
        }
      }
      const onBlur = (): void => finish(false)

      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onCancel)
      window.addEventListener('keydown', onKeyDown)
      window.addEventListener('blur', onBlur)
    },
    [barRef, disabled]
  )

  const consumeSuppressedClick = useCallback((tabId: string): boolean => {
    if (suppressNextClickRef.current !== tabId) {
      return false
    }
    suppressNextClickRef.current = null
    return true
  }, [])

  return {
    draggingTabId,
    dropIndicatorX,
    startTabReorder,
    consumeSuppressedClick
  }
}
