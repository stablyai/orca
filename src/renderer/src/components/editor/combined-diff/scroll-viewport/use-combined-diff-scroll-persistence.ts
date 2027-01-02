import { useLayoutEffect } from 'react'
import type React from 'react'
import type { ProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import {
  readCombinedDiffViewMemory,
  rememberCombinedDiffView,
  type CombinedDiffViewLease
} from '../remember-view/combined-diff-view-cache'
import type { CombinedDiffScrollAnchors } from './use-combined-diff-scroll-anchors'

export function useCombinedDiffScrollPersistence({
  anchors,
  entrySignature,
  hasDirectScrollInput,
  memoryLeaseRef,
  programmaticScrollMarks,
  requestScrollRestore,
  scrollContainerRef,
  scrollOffsetRef,
  sectionCount,
  sectionHeights,
  sections,
  updateScrollbar,
  viewStateKey
}: {
  anchors: CombinedDiffScrollAnchors
  entrySignature: string
  hasDirectScrollInput: () => boolean
  memoryLeaseRef: React.RefObject<CombinedDiffViewLease | null>
  programmaticScrollMarks: ProgrammaticScrollMarks
  requestScrollRestore: () => void
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
  scrollOffsetRef: React.RefObject<number>
  sectionCount: number
  sectionHeights: Record<number, number>
  sections: DiffSection[]
  updateScrollbar: () => void
  viewStateKey: string
}): void {
  const { persistScrollAnchor, recordVirtualScrollAnchor, writeScrollAnchor } = anchors

  useLayoutEffect(() => {
    const container = scrollContainerRef.current
    if (!container) {
      return
    }

    const memory = readCombinedDiffViewMemory(viewStateKey)
    if (memory?.view && memory.view.entrySignature === entrySignature) {
      scrollOffsetRef.current = memory.scrollTop ?? 0
    }

    let anchorIdleTimerId: number | null = null
    let anchorFrameId: number | null = null
    const cancelScheduledAnchorPersist = (): void => {
      if (anchorIdleTimerId !== null) {
        window.clearTimeout(anchorIdleTimerId)
        anchorIdleTimerId = null
      }
      if (anchorFrameId !== null) {
        window.cancelAnimationFrame(anchorFrameId)
        anchorFrameId = null
      }
    }
    const scheduleSettledAnchorPersist = (): void => {
      cancelScheduledAnchorPersist()
      anchorIdleTimerId = window.setTimeout(() => {
        anchorIdleTimerId = null
        if (hasDirectScrollInput()) {
          // Idle timers can fire mid-wheel while TanStack’s virtual window is still transitional.
          scheduleSettledAnchorPersist()
          return
        }
        anchorFrameId = window.requestAnimationFrame(() => {
          anchorFrameId = null
          persistScrollAnchor()
        })
      }, 150)
    }

    const cacheScrollPosition = (scrollTop: number): void => {
      scrollOffsetRef.current = scrollTop
      writeScrollAnchor()
      updateScrollbar()
      rememberCombinedDiffView(memoryLeaseRef.current, { scrollTop })
    }
    let lastScrollHeight = container.scrollHeight
    const handleScroll = (event: Event): void => {
      const scrollTop = container.scrollTop
      const scrollHeight = container.scrollHeight
      const maxScrollTop = Math.max(0, scrollHeight - container.clientHeight)
      const shrank = scrollHeight < lastScrollHeight - 1
      lastScrollHeight = scrollHeight
      if (
        programmaticScrollMarks.consume(event, scrollTop, maxScrollTop) ||
        scrollTop === scrollOffsetRef.current
      ) {
        updateScrollbar()
        return
      }
      if (shrank && scrollTop >= maxScrollTop - 1 && scrollOffsetRef.current > maxScrollTop + 1) {
        // A newly unreachable offset clamped to max is browser layout, not user intent; restore the anchor instead of recording it.
        requestScrollRestore()
        updateScrollbar()
        return
      }
      // Unmarked scrolls are user intent even if main-thread jank delays their events.
      recordVirtualScrollAnchor(scrollTop)
      cacheScrollPosition(scrollTop)
      scheduleSettledAnchorPersist()
    }

    // Detach during layout so outgoing tabs snapshot before teardown emits a reset-to-top scroll.
    updateScrollbar()
    const resizeObserver = new ResizeObserver(updateScrollbar)
    resizeObserver.observe(container)
    container.addEventListener('scroll', handleScroll)
    return () => {
      cancelScheduledAnchorPersist()
      cacheScrollPosition(scrollOffsetRef.current)
      resizeObserver.disconnect()
      container.removeEventListener('scroll', handleScroll)
    }
  }, [
    entrySignature,
    hasDirectScrollInput,
    memoryLeaseRef,
    persistScrollAnchor,
    programmaticScrollMarks,
    recordVirtualScrollAnchor,
    requestScrollRestore,
    scrollContainerRef,
    scrollOffsetRef,
    sectionCount,
    updateScrollbar,
    writeScrollAnchor,
    viewStateKey
  ])

  useLayoutEffect(() => {
    updateScrollbar()
    const container = scrollContainerRef.current
    if (!container || container.scrollTop <= 0) {
      return
    }

    let frameId: number | null = null
    const timerId = window.setTimeout(() => {
      if (!container.isConnected || hasDirectScrollInput()) {
        return
      }
      frameId = window.requestAnimationFrame(() => {
        frameId = null
        persistScrollAnchor()
      })
    }, 300)

    return () => {
      window.clearTimeout(timerId)
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId)
      }
    }
  }, [
    hasDirectScrollInput,
    persistScrollAnchor,
    scrollContainerRef,
    sectionHeights,
    sections,
    updateScrollbar
  ])
}
