// Instant jumps still settle as virtualized rows are measured; retain the target until arrival.

import { useCallback, useLayoutEffect, useRef } from 'react'
import type { VirtualItem, Virtualizer } from '@tanstack/react-virtual'
import {
  heldOffset,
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

type HeldAlign = (
  | { index: number; edge: NativeChatAlignEdge; key: VirtualItem['key'] }
  | { offset: number }
) & {
  arrived: boolean
  /** The row's index in the list being measured, which `index` follows at the commit. */
  measured?: { list: unknown; index: number }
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
   * Whether a resize of this row moves the held jump's row, visible or not: for an end-aligned jump
   * that row or any above it, else a row above it measured for the first time. The row is held by
   * key, so rows inserted or removed before it don't retarget the hold.
   */
  pinsGrowthAbove: (item: VirtualItem, instance: Virtualizer<HTMLDivElement, Element>) => boolean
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
      itemKeys[held.index] === held.key
    ) {
      return
    }
    held.index = itemKeys.indexOf(String(held.key))
    if (held.index === -1 || !isOnTarget(held, container)) {
      releaseIndexTarget()
      return
    }
    jumpToRow(virtualizer, held.index, held.edge)
  }, [isOnTarget, isVisible, itemKeys, releaseIndexTarget, scrollRef, virtualizer])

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
        alignRef.current = {
          index,
          edge,
          key: virtualizer.options.getItemKey(index),
          arrived: false
        }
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
      alignRef.current = { offset: top, arrived: false }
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
    [finishReaderTakeover, holdJumpDrawnAbove, programmaticScrollMarks, scrollRef, virtualizer]
  )

  const isAlignPending = useCallback(() => {
    const pending = alignRef.current
    const container = scrollRef.current
    if (pending === null || !container) {
      return false
    }
    const isThere = isOnTarget(pending, container)
    if (pending.arrived && !isThere) {
      // The view left without a tracked gesture (scrollbar or selection drag).
      alignRef.current = null
    }
    pending.arrived = pending.arrived || isThere
    return !pending.arrived
  }, [isOnTarget, scrollRef])

  const endAlign = useCallback(() => {
    alignRef.current = null
  }, [])
  const isAlignHeld = useCallback(() => alignRef.current !== null, [])
  const pinsGrowthAbove = useCallback(
    (item: VirtualItem, instance: Virtualizer<HTMLDivElement, Element>) => {
      const held = alignRef.current
      if (held === null || !('index' in held)) {
        return false
      }
      const list = instance.options.getItemKey
      if (held.measured?.list !== list) {
        // One scan per new list, not one per row.
        const rows = instance.measurementsCache
        const isInPlace = rows[held.index]?.key === held.key
        const index = isInPlace ? held.index : rows.findIndex((row) => row.key === held.key)
        held.measured = { list, index }
      }
      return held.edge === 'end'
        ? item.index <= held.measured.index
        : item.index < held.measured.index && !instance.itemSizeCache.has(item.key)
    },
    []
  )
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
    pinsGrowthAbove,
    releaseEndPin
  }
}
