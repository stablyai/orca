// Instant jumps still settle as virtualized rows are measured; retain the target until arrival.

import { useCallback, useLayoutEffect, useRef } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import {
  heldOffset,
  isJumpInFlight,
  jumpToRow
} from '@/lib/list-interaction/virtualized-scrolling/live-scroll-adjustment'
import type { ProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'

/** How close to its target a jump counts as arrived: sub-pixel and zoom rounding. */
export const ALIGN_ARRIVED_PX = 2

/** Sum container-relative offsetTop; rows use top positioning so offsets remain valid through virtualization. Null without an offset-parent chain. */
export function nativeChatScrollOffsetWithin(
  element: HTMLElement,
  container: HTMLElement
): number | null {
  let top = 0
  let node: HTMLElement | null = element
  while (node !== null && node !== container) {
    top += node.offsetTop
    // DOM without layout has no offsetParent; return null so callers defer placement.
    const parent = node.offsetParent as HTMLElement | null | undefined
    node = parent && typeof parent.offsetTop === 'number' ? parent : null
  }
  return node === container ? top : null
}

/**
 * How far a row draws above its own top: a slot that carries on a run of notes pulls up into the
 * row gap, so the window places it a gap below the row before while its first note sits higher.
 */
export function nativeChatRowDrawnAbove(element: HTMLElement, rowTop?: number): number {
  const content = element.firstElementChild
  if (!(content instanceof HTMLElement)) {
    return 0
  }
  return Math.max(
    0,
    (rowTop ?? element.getBoundingClientRect().top) - content.getBoundingClientRect().top
  )
}

export type NativeChatAlignEdge = 'start' | 'end'

/** Fallback when layout provides no offset-parent chain. */
function rectOffsetWithin(element: HTMLElement, container: HTMLElement): number {
  return (
    container.scrollTop +
    element.getBoundingClientRect().top -
    container.getBoundingClientRect().top
  )
}

/** `index` is the row's place in the current list, `aimed` its place when the view was last put there. */
type HeldRow = { index: number; aimed: number; edge: NativeChatAlignEdge; key: string }
type HeldAlign = HeldRow | { offset: number }

function indexNow(held: HeldRow, itemKeys: readonly string[]): number {
  // Gone once is gone: the commit ends that hold.
  if (held.index !== -1 && itemKeys[held.index] !== held.key) {
    held.index = itemKeys.indexOf(held.key)
  }
  return held.index
}

export function useNativeChatViewportAlign({
  scrollRef,
  virtualizer,
  finishReaderTakeover,
  programmaticScrollMarks,
  holdJumpDrawnAbove,
  itemKeys,
  isVisible,
  transcriptKey
}: {
  scrollRef: React.RefObject<HTMLDivElement | null>
  virtualizer: Virtualizer<HTMLDivElement, Element>
  finishReaderTakeover: () => void
  programmaticScrollMarks: ProgrammaticScrollMarks
  /** Keeps the virtualizer's `scrollPaddingStart` at the held jump's `drawnAbove` across renders. */
  holdJumpDrawnAbove: (px: number) => void
  /** The rows' keys, in order; a new list re-aims a held jump at its row's new index. */
  itemKeys: readonly string[]
  isVisible: boolean
  transcriptKey?: string
}): {
  /** `end` brings the row's end to the viewport's bottom instead, for the newest of a run. */
  /** `inset` lands that many pixels into the row, for a reader returning mid-message. */
  alignToViewportTop: (element: HTMLElement, edge?: NativeChatAlignEdge, inset?: number) => void
  /** The same by index, for a row not drawn yet; `drawnAbove` leaves that room over it. */
  alignIndex: (index: number, edge: NativeChatAlignEdge, drawnAbove: number) => void
  isAlignPending: () => boolean
  /** Another write, or the reader, took the scroll. */
  endAlign: () => void
  /** The latest jump, a new object each, until the reader or another write takes the scroll. Growth
   *  inside its row can move the view off its target, which ends the hold but not this. */
  latestJump: () => object | null
  /**
   * Whether a resize of the row at this index moves the held row: itself if end-aligned, or any
   * above it, visible or not. The row is held by key, so rows inserted or removed before it
   * don't retarget the hold; once it is no longer drawn the hold ends.
   */
  pinsGrowthAbove: (index: number) => boolean
  /** The view stays where it is, and is no longer the jump's. */
  releaseIndexTarget: () => void
} {
  /** The row or offset `alignToViewportTop` scrolled to, until something else takes the scroll. */
  const alignRef = useRef<HeldAlign | null>(null)
  const latestJumpRef = useRef<HeldAlign | null>(null)
  const hold = useCallback((held: HeldAlign | null) => {
    alignRef.current = held
    latestJumpRef.current = held
  }, [])
  useLayoutEffect(() => hold(null), [hold, transcriptKey])

  const releaseIndexTarget = useCallback(() => {
    hold(null)
    // Only that: a position noted here would make the list take the scroll event for old news and draw no rows.
    virtualizer.cancelScroll()
  }, [hold, virtualizer])

  // Read actual geometry; stale scroll marks/end events can precede the jump’s first frame.
  const isOnTarget = useCallback(
    (held: HeldAlign, container: HTMLDivElement) => {
      const target =
        'index' in held ? virtualizer.getOffsetForIndex(held.index, held.edge)?.[0] : held.offset
      const max = Math.max(0, container.scrollHeight - container.clientHeight)
      return (
        target === undefined ||
        Math.abs(container.scrollTop - Math.min(target - heldOffset(virtualizer), max)) <=
          ALIGN_ARRIVED_PX
      )
    },
    [virtualizer]
  )

  // The virtualizer settles a jump by index: rows inserted or removed above its row (older history
  // landing mid-settle) would retarget it to whatever row now has that index. Re-aim a jump the
  // view still rests on; release one the view left without a tracked gesture (selection drag).
  useLayoutEffect(() => {
    const held = alignRef.current
    const container = scrollRef.current
    if (
      !isVisible ||
      !container ||
      held === null ||
      !('index' in held) ||
      indexNow(held, itemKeys) === held.aimed
    ) {
      return
    }
    if (held.index === -1 || !(isJumpInFlight(virtualizer) || isOnTarget(held, container))) {
      releaseIndexTarget()
      return
    }
    held.aimed = held.index
    jumpToRow(virtualizer, held.index, held.edge)
  }, [isOnTarget, isVisible, itemKeys, releaseIndexTarget, scrollRef, virtualizer])

  const holdRow = useCallback(
    (index: number, edge: NativeChatAlignEdge, drawnAbove: number) => {
      // Target the row's index so measurements can correct its landing offset. Only these jumps
      // align by index, so the scroll padding lands just this row by what it draws.
      if (virtualizer.options.scrollPaddingStart !== drawnAbove) {
        virtualizer.setOptions({
          ...virtualizer.options,
          scrollPaddingStart: drawnAbove
        })
        holdJumpDrawnAbove(drawnAbove)
      }
      hold({ index, aimed: index, edge, key: String(virtualizer.options.getItemKey(index)) })
    },
    [hold, holdJumpDrawnAbove, virtualizer]
  )

  const alignIndex = useCallback(
    (index: number, edge: NativeChatAlignEdge, drawnAbove: number) => {
      finishReaderTakeover()
      holdRow(index, edge, drawnAbove)
      // Not `jumpToRow`: it notes the position, so the list would draw no rows there.
      virtualizer.scrollToIndex(index, { align: edge, behavior: 'auto' })
    },
    [finishReaderTakeover, holdRow, virtualizer]
  )

  const alignToViewportTop = useCallback(
    (element: HTMLElement, edge: NativeChatAlignEdge = 'start', inset = 0) => {
      const container = scrollRef.current
      if (!container) {
        return
      }
      finishReaderTakeover()
      const index = Number.parseInt(element.dataset.index ?? '', 10)
      // A row drawn above its own top lands by what it draws, so its first line stays in view.
      const drawnAbove = edge === 'start' ? nativeChatRowDrawnAbove(element) - inset : 0
      // Use the virtualizer to replace its pending jump reconciliation instead of racing it.
      if (virtualizer.scrollElement && !Number.isNaN(index)) {
        holdRow(index, edge, drawnAbove)
        jumpToRow(virtualizer, index, edge)
        return
      }
      // A folded member sits inside a second virtualizer. Its drawn rect includes the gaps both windows applied.
      const offset = element.hasAttribute('data-native-chat-bot-fold-member')
        ? rectOffsetWithin(element, container)
        : (nativeChatScrollOffsetWithin(element, container) ?? rectOffsetWithin(element, container))
      const start = offset - drawnAbove
      const top =
        edge === 'end' ? Math.max(0, start + element.offsetHeight - container.clientHeight) : start
      hold({ offset: top })
      if (virtualizer.scrollElement) {
        virtualizer.scrollToOffset(top, { align: 'start', behavior: 'auto' })
        return
      }
      const max = Math.max(0, container.scrollHeight - container.clientHeight)
      const landing = Math.max(0, Math.min(top, max))
      if (container.scrollTop !== landing) {
        programmaticScrollMarks.mark(landing)
      }
      container.scrollTo({ top, behavior: 'auto' })
    },
    [finishReaderTakeover, hold, holdRow, programmaticScrollMarks, scrollRef, virtualizer]
  )

  const isAlignPending = useCallback(() => {
    const pending = alignRef.current
    const container = scrollRef.current
    if (pending === null || !container || isOnTarget(pending, container)) {
      return false
    }
    if (!isJumpInFlight(virtualizer)) {
      // The view left without a tracked gesture (scrollbar or selection drag).
      alignRef.current = null
    }
    return alignRef.current !== null
  }, [isOnTarget, scrollRef, virtualizer])

  const endAlign = useCallback(() => hold(null), [hold])
  const latestJump = useCallback(() => latestJumpRef.current, [])
  const pinsGrowthAbove = useCallback(
    (index: number) => {
      const held = alignRef.current
      if (held === null || !('index' in held)) {
        return false
      }
      const heldIndex = indexNow(held, itemKeys)
      return held.edge === 'end' ? index <= heldIndex : index < heldIndex
    },
    [itemKeys]
  )

  return {
    alignToViewportTop,
    alignIndex,
    isAlignPending,
    endAlign,
    latestJump,
    pinsGrowthAbove,
    releaseIndexTarget
  }
}
