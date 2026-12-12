import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import type { ProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import { hasMeasurableViewport } from './native-chat-autoscroll'

/** Sub-pixel and zoom rounding count as the same offset. */
export const SCROLL_RESYNC_PX = 1

/**
 * Where the transcript's scroller belongs when it no longer holds the offset the virtualizer
 * knows. Null when the two agree, or when the virtualizer has heard no offset yet.
 */
export function resolveScrollResyncOffset({
  domOffset,
  virtualOffset
}: {
  domOffset: number
  /** The offset the virtualizer last heard from the scroller. */
  virtualOffset: number | null | undefined
}): number | null {
  if (virtualOffset === null || virtualOffset === undefined) {
    return null
  }
  if (Math.abs(domOffset - virtualOffset) <= SCROLL_RESYNC_PX) {
    return null
  }
  return virtualOffset
}

/**
 * Put the scroller back where the transcript means to be when it lost its offset.
 *
 * Moving a pane's DOM resets the scroller's offset without a scroll event, so the virtualizer
 * keeps rendering the rows the reader was looking at while the viewport sits elsewhere. A
 * reader's own scroll reaches the virtualizer before the next frame, so a loss is only acted on
 * once the disagreement survives a frame.
 */
export function useNativeChatScrollResync({
  scrollRef,
  isVisible,
  isAlignPending,
  readVirtualOffset,
  hasPendingProgrammaticScroll,
  restoreScrollOffset
}: {
  scrollRef: React.RefObject<HTMLDivElement | null>
  isVisible: boolean
  /** A jump owns the scroll while it settles. */
  isAlignPending: () => boolean
  readVirtualOffset: () => number | null | undefined
  /** Whether an application write is still owed a scroll event at this offset. */
  hasPendingProgrammaticScroll: (offset: number) => boolean
  restoreScrollOffset: (offset: number) => void
}): () => void {
  const frameRef = useRef<number | null>(null)
  const isVisibleRef = useRef(isVisible)
  /** The last restore that did not move the scroller; retrying it would write the same offset. */
  const lastRestoreRef = useRef<{ target: number; domOffset: number; range: number } | null>(null)

  useLayoutEffect(() => {
    isVisibleRef.current = isVisible
  }, [isVisible])

  const cancelPendingResync = useCallback(() => {
    if (frameRef.current !== null) {
      window.cancelAnimationFrame(frameRef.current)
      frameRef.current = null
    }
  }, [])

  useEffect(() => cancelPendingResync, [cancelPendingResync])

  const resolveTarget = useCallback(
    (scroller: HTMLElement): number | null =>
      resolveScrollResyncOffset({
        domOffset: scroller.scrollTop,
        virtualOffset: readVirtualOffset()
      }),
    [readVirtualOffset]
  )

  /**
   * The target of a restore that landed short of it, once the scroller can reach it. The
   * virtualizer adopts the clamped landing, so it no longer holds the target; a scroller that
   * moved since the attempt means the reader took over and the target is gone.
   */
  const pendingRestoreTarget = useCallback((scroller: HTMLElement): number | null => {
    const pending = lastRestoreRef.current
    if (!pending) {
      return null
    }
    if (pending.target <= pending.domOffset || pending.domOffset !== scroller.scrollTop) {
      lastRestoreRef.current = null
      return null
    }
    const range = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
    return pending.target <= range ? pending.target : null
  }, [])

  return useCallback(() => {
    const element = scrollRef.current
    if (!element || !isVisibleRef.current) {
      return
    }
    if (isAlignPending() || frameRef.current !== null) {
      return
    }
    // The scroller and the virtualizer agree: the reader's offset is intact, unless a restore
    // landed short of its target and the scroller can reach that target now.
    const target = resolveTarget(element) ?? pendingRestoreTarget(element)
    if (target === null) {
      return
    }
    if (!hasMeasurableViewport(element) || hasPendingProgrammaticScroll(element.scrollTop)) {
      return
    }
    // A reader's scroll reaches the virtualizer before the next frame; only a disagreement
    // that survives it is a lost offset.
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = null
      const current = scrollRef.current
      if (!current || !isVisibleRef.current || !hasMeasurableViewport(current)) {
        return
      }
      if (isAlignPending() || hasPendingProgrammaticScroll(current.scrollTop)) {
        return
      }
      const target = resolveTarget(current) ?? pendingRestoreTarget(current)
      if (target === null) {
        return
      }
      const range = Math.max(0, current.scrollHeight - current.clientHeight)
      const lastRestore = lastRestoreRef.current
      // A restore that could not move the scroller waits for the scroll range to change.
      if (
        lastRestore &&
        lastRestore.target === target &&
        lastRestore.domOffset === current.scrollTop &&
        lastRestore.range === range
      ) {
        return
      }
      restoreScrollOffset(target)
      lastRestoreRef.current = {
        target,
        domOffset: scrollRef.current?.scrollTop ?? current.scrollTop,
        range
      }
    })
  }, [
    hasPendingProgrammaticScroll,
    isAlignPending,
    pendingRestoreTarget,
    resolveTarget,
    restoreScrollOffset,
    scrollRef
  ])
}

export function useNativeChatTranscriptScrollResync({
  scrollRef,
  isVisible,
  isAlignPending,
  virtualizer,
  programmaticScrollMarks,
  restoreScrollOffset
}: {
  scrollRef: React.RefObject<HTMLDivElement | null>
  isVisible: boolean
  isAlignPending: () => boolean
  virtualizer: Virtualizer<HTMLDivElement, Element>
  programmaticScrollMarks: ProgrammaticScrollMarks
  restoreScrollOffset: (offset: number) => void
}): void {
  const readVirtualOffset = useCallback(() => virtualizer.scrollOffset, [virtualizer])
  const hasPendingProgrammaticScroll = useCallback(
    (offset: number) => {
      const element = scrollRef.current
      return (
        element !== null &&
        programmaticScrollMarks.hasPendingScrollOffset(
          offset,
          Math.max(0, element.scrollHeight - element.clientHeight)
        )
      )
    },
    [programmaticScrollMarks, scrollRef]
  )
  const resync = useNativeChatScrollResync({
    scrollRef,
    isVisible,
    isAlignPending,
    readVirtualOffset,
    hasPendingProgrammaticScroll,
    restoreScrollOffset
  })
  useLayoutEffect(() => {
    resync()
  })
  useEffect(() => {
    const element = scrollRef.current
    if (!element || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(resync)
    observer.observe(element)
    return () => observer.disconnect()
  }, [resync, scrollRef])
}
