import { useCallback, useEffect, useRef } from 'react'
import type React from 'react'
import {
  beginCombinedDiffScrollbarDrag,
  type CombinedDiffScrollbarDragCleanup
} from './combined-diff-scrollbar-drag'

const COMBINED_DIFF_SCROLLBAR_THUMB_MIN_HEIGHT = 64

export type CombinedDiffScrollbar = {
  cleanupActiveScrollbarDrag: () => void
  handleScrollbarPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void
  scrollbarTrackRef: React.RefObject<HTMLDivElement | null>
  scrollbarThumbRef: React.RefObject<HTMLDivElement | null>
  updateScrollbar: () => void
}

export function useCombinedDiffScrollbar({
  markDirectScrollInput,
  scrollContainerRef
}: {
  markDirectScrollInput: () => void
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
}): CombinedDiffScrollbar {
  const scrollbarTrackRef = useRef<HTMLDivElement | null>(null)
  const scrollbarThumbRef = useRef<HTMLDivElement | null>(null)
  const activeScrollbarDragCleanupRef = useRef<CombinedDiffScrollbarDragCleanup | null>(null)

  const updateScrollbar = useCallback(() => {
    const track = scrollbarTrackRef.current
    const thumb = scrollbarThumbRef.current
    const container = scrollContainerRef.current
    if (!container || container.scrollHeight <= container.clientHeight + 1) {
      if (track && track.style.display !== 'none') {
        track.style.display = 'none'
      }
      return
    }

    const trackHeight = Math.max(1, container.clientHeight - 8)
    const maxScrollTop = Math.max(1, container.scrollHeight - container.clientHeight)
    const height = Math.min(
      trackHeight,
      Math.max(
        COMBINED_DIFF_SCROLLBAR_THUMB_MIN_HEIGHT,
        (container.clientHeight / container.scrollHeight) * trackHeight
      )
    )
    const top = ((trackHeight - height) * container.scrollTop) / maxScrollTop
    // Update scrollbar geometry directly on DOM refs so scrolling never triggers React re-renders.
    if (track && track.style.display !== '') {
      track.style.display = ''
    }
    if (thumb) {
      thumb.style.top = `${top}px`
      thumb.style.height = `${height}px`
    }
  }, [scrollContainerRef])

  const cleanupActiveScrollbarDrag = useCallback((): void => {
    activeScrollbarDragCleanupRef.current?.()
  }, [])

  useEffect(() => cleanupActiveScrollbarDrag, [cleanupActiveScrollbarDrag])

  const handleScrollbarPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const container = scrollContainerRef.current
      if (!container) {
        return
      }

      event.preventDefault()
      markDirectScrollInput()
      const track = event.currentTarget
      const thumb =
        event.target instanceof HTMLElement
          ? event.target.closest('[data-combined-diff-scrollbar-thumb]')
          : null

      const getLiveThumbHeight = (): number => {
        const trackHeight = Math.max(1, track.getBoundingClientRect().height)
        return Math.min(
          trackHeight,
          Math.max(
            COMBINED_DIFF_SCROLLBAR_THUMB_MIN_HEIGHT,
            (container.clientHeight / container.scrollHeight) * trackHeight
          )
        )
      }

      const getScrollTopForPointer = (clientY: number, grabOffset: number): number => {
        const trackRect = track.getBoundingClientRect()
        const trackHeight = Math.max(1, trackRect.height)
        const thumbHeight = getLiveThumbHeight()
        const maxThumbTop = Math.max(1, trackHeight - thumbHeight)
        const maxScrollTop = Math.max(1, container.scrollHeight - container.clientHeight)
        const thumbTop = Math.max(0, Math.min(maxThumbTop, clientY - trackRect.top - grabOffset))
        return (thumbTop / maxThumbTop) * maxScrollTop
      }

      const grabOffset = thumb
        ? event.clientY - thumb.getBoundingClientRect().top
        : getLiveThumbHeight() / 2

      if (!thumb) {
        container.scrollTop = getScrollTopForPointer(event.clientY, grabOffset)
        updateScrollbar()
      }

      const handlePointerMove = (moveEvent: PointerEvent): void => {
        moveEvent.preventDefault()
        markDirectScrollInput()
        container.scrollTop = getScrollTopForPointer(moveEvent.clientY, grabOffset)
        updateScrollbar()
      }
      cleanupActiveScrollbarDrag()
      let cleanupPointerDrag: CombinedDiffScrollbarDragCleanup
      cleanupPointerDrag = beginCombinedDiffScrollbarDrag({
        track,
        pointerId: event.pointerId,
        onPointerMove: handlePointerMove,
        onEnd: () => {
          if (activeScrollbarDragCleanupRef.current === cleanupPointerDrag) {
            activeScrollbarDragCleanupRef.current = null
          }
        }
      })
      activeScrollbarDragCleanupRef.current = cleanupPointerDrag
    },
    [cleanupActiveScrollbarDrag, markDirectScrollInput, scrollContainerRef, updateScrollbar]
  )

  return {
    cleanupActiveScrollbarDrag,
    handleScrollbarPointerDown,
    scrollbarTrackRef,
    scrollbarThumbRef,
    updateScrollbar
  }
}
