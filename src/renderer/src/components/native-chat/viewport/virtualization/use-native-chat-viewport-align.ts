// Instant jumps still settle as virtualized rows are measured; retain the target until arrival.

import { useCallback, useLayoutEffect, useRef } from 'react'
import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual'
import { UNSEEN_SCROLL_PX } from '@/lib/list-interaction/virtualized-scrolling/live-scroll-adjustment'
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

type HeldAlign = (
  | { index: number; edge: NativeChatAlignEdge; key: VirtualItem['key'] }
  | { offset: number }
) & {
  arrived: boolean
}

function reaim(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  { index, edge }: Extract<HeldAlign, { index: number }>,
  onSettled: (reached: boolean) => void
): void {
  const target = virtualizer.getOffsetForIndex(index, edge)?.[0]
  virtualizer.scrollToIndex(index, { align: edge, behavior: 'auto', onSettled })
  if (target !== undefined) {
    // Read already: rows measured before the scroll event must still move a reader who takes over.
    virtualizer.scrollOffset = target
  }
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
  isAlignPending: () => boolean
  /** Another write, or the reader, took the scroll. */
  endAlign: () => void
  /** Whether the view is still the jump's: settling, or resting where it landed. */
  isAlignHeld: () => boolean
  /**
   * Whether a resize of the row at this index moves an end-aligned jump's row: that row or any
   * above it, visible or not. The row is held by key, so rows inserted or removed before it
   * don't retarget the hold; once it is no longer drawn the hold ends.
   */
  pinsEndGrowth: (index: number, measurements: readonly VirtualItem[]) => boolean
  /** A reader acting on the content owns what it moves: an end-aligned jump stops holding its row. */
  releaseEndPin: () => void
} {
  /** The row or offset `alignToViewportTop` scrolled to, until something else takes the scroll. */
  const alignRef = useRef<HeldAlign | null>(null)
  useLayoutEffect(() => {
    alignRef.current = null
  }, [transcriptKey])

  const releaseIndexTarget = useCallback(() => {
    alignRef.current = null
    // The virtualizer keeps reconciling its index target; rebase it where the view is.
    const container = scrollRef.current
    if (container && virtualizer.scrollElement) {
      virtualizer.scrollToOffset(container.scrollTop, { behavior: 'auto' })
    }
  }, [scrollRef, virtualizer])

  /** Holds a jump for its command, which reports once when it is over; a newer jump keeps its own hold. */
  const holdUntilSettled = useCallback((held: HeldAlign) => {
    alignRef.current = held
    return (reached: boolean) => {
      if (alignRef.current !== held) {
        return
      }
      if (reached) {
        held.arrived = true
      } else {
        alignRef.current = null
      }
    }
  }, [])

  // Read actual geometry; stale scroll marks/end events can precede the jump’s first frame.
  const isOnTarget = useCallback(
    (held: HeldAlign, container: HTMLDivElement) => {
      const target =
        'index' in held ? virtualizer.getOffsetForIndex(held.index, held.edge)?.[0] : held.offset
      const max = Math.max(0, container.scrollHeight - container.clientHeight)
      return (
        target === undefined ||
        Math.abs(container.scrollTop - Math.min(target, max)) <= ALIGN_ARRIVED_PX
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
      itemKeys[held.index] === held.key
    ) {
      return
    }
    // The virtualizer leaves the view alone while it has yet to read the jump's write back, so the
    // view still rests where that write put it, in the old rows. Private in virtual-core 3.20.
    const command = virtualizer['scrollState']
    const isUnread =
      command?.index === held.index &&
      Math.abs(container.scrollTop - command.lastTargetOffset) <= ALIGN_ARRIVED_PX
    const moved = { ...held, index: itemKeys.indexOf(String(held.key)) }
    if (moved.index === -1 || !(isUnread || isOnTarget(moved, container))) {
      releaseIndexTarget()
      return
    }
    reaim(virtualizer, moved, holdUntilSettled(moved))
  }, [
    holdUntilSettled,
    isOnTarget,
    isVisible,
    itemKeys,
    releaseIndexTarget,
    scrollRef,
    virtualizer
  ])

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
        // Target the row's index so measurements can correct its landing offset. Only these jumps
        // align by index, so the scroll padding lands just this row by what it draws.
        if (virtualizer.options.scrollPaddingStart !== drawnAbove) {
          virtualizer.setOptions({
            ...virtualizer.options,
            scrollPaddingStart: drawnAbove
          })
          holdJumpDrawnAbove(drawnAbove)
        }
        const held = { index, edge, key: virtualizer.options.getItemKey(index), arrived: false }
        const onSettled = holdUntilSettled(held)
        // Unclamped: a row the list is still too short to reach needs its command.
        const rowStart = virtualizer.measurementsCache[index]?.start
        const isInPlace = (offset: number | null) =>
          offset !== null && Math.abs(container.scrollTop - offset) <= UNSEEN_SCROLL_PX
        if (
          edge === 'start' &&
          rowStart !== undefined &&
          isInPlace(rowStart - drawnAbove) &&
          isInPlace(virtualizer.scrollOffset)
        ) {
          // A write that moves nothing is never read back, and until it is, corrections are dropped.
          virtualizer.cancelScroll()
          held.arrived = true
          return
        }
        virtualizer.scrollToIndex(index, { align: edge, behavior: 'auto', onSettled })
        return
      }
      // A folded member sits inside a second virtualizer. Its drawn rect includes the gaps both windows applied.
      const offset = element.hasAttribute('data-native-chat-bot-fold-member')
        ? rectOffsetWithin(element, container)
        : (nativeChatScrollOffsetWithin(element, container) ?? rectOffsetWithin(element, container))
      const start = offset - drawnAbove
      const top =
        edge === 'end' ? Math.max(0, start + element.offsetHeight - container.clientHeight) : start
      const onSettled = holdUntilSettled({ offset: top, arrived: false })
      if (virtualizer.scrollElement) {
        virtualizer.scrollToOffset(top, { align: 'start', behavior: 'auto', onSettled })
        return
      }
      const max = Math.max(0, container.scrollHeight - container.clientHeight)
      const landing = Math.max(0, Math.min(top, max))
      if (container.scrollTop !== landing) {
        programmaticScrollMarks.mark(landing)
      }
      container.scrollTo({ top, behavior: 'auto' })
    },
    [
      finishReaderTakeover,
      holdJumpDrawnAbove,
      holdUntilSettled,
      programmaticScrollMarks,
      scrollRef,
      virtualizer
    ]
  )

  const isAlignPending = useCallback(() => {
    const pending = alignRef.current
    const container = scrollRef.current
    if (pending === null || pending.arrived || !container) {
      return false
    }
    if (isOnTarget(pending, container)) {
      pending.arrived = true
      return false
    }
    return true
  }, [isOnTarget, scrollRef])

  const endAlign = useCallback(() => {
    alignRef.current = null
  }, [])
  const isAlignHeld = useCallback(() => alignRef.current !== null, [])
  const pinsEndGrowth = useCallback((index: number, measurements: readonly VirtualItem[]) => {
    const held = alignRef.current
    if (held === null || !('index' in held) || held.edge !== 'end') {
      return false
    }
    // One read while the row stays put; scan only until the commit re-aims or releases the jump.
    const at =
      measurements[held.index]?.key === held.key
        ? held.index
        : measurements.findIndex((item) => item.key === held.key)
    return at !== -1 && index <= at
  }, [])
  const releaseEndPin = useCallback(() => {
    const held = alignRef.current
    if (held !== null && 'index' in held && held.edge === 'end') {
      releaseIndexTarget()
    }
  }, [releaseIndexTarget])

  return {
    alignToViewportTop,
    isAlignPending,
    endAlign,
    isAlignHeld,
    pinsEndGrowth,
    releaseEndPin
  }
}
