// Virtualizer owns row anchoring (the fallback anchor covers rows it drops); scroll hook owns follow intent. Use container coordinates and never reattach a parked reader from geometry alone.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer, type Virtualizer } from '@tanstack/react-virtual'
import {
  observeLiveOffset,
  readerScrollOffset,
  createLiveScrollToFn,
  isRowAboveReader,
  markLayoutCommitted,
  noteReaderTravel,
  readerMovedBeforeCommit
} from '@/lib/list-interaction/virtualized-scrolling/live-scroll-adjustment'
import { createProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import {
  NATIVE_CHAT_ROW_GAP_PX,
  type NativeChatRowTypography,
  DEFAULT_ROW_TYPOGRAPHY
} from './native-chat-row-height-estimate'
import { useNativeChatRowMeasure } from './use-native-chat-row-measure'
import { useNativeChatRestoreFindAnchor } from '../find/NativeChatFindLayoutAnchor'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { useNativeChatDisclosureReader } from '../../messages/disclosure/native-chat-disclosure-store'
import { useNativeChatViewportAlign } from './use-native-chat-viewport-align'
import type { NativeChatTranscriptWindow } from './native-chat-transcript-window-types'
import { useNativeChatScrollMargin } from './use-native-chat-scroll-margin'
import {
  useNativeChatItemLayout,
  useNativeChatRetiredMeasurements
} from './use-native-chat-retired-measurements'
import {
  useNativeChatWindowRange,
  measureNativeChatRowElement,
  syncVirtualizerKeptRowSizesOnSwap,
  useNativeChatKeptRowSizesEffects,
  useNativeChatKeptRowSizesState
} from './use-native-chat-kept-row-sizes'
import { useNativeChatFallbackAnchor } from './use-native-chat-fallback-anchor'
import { nextKeyedTranscriptState } from '../keyed-transcript-state'
import { geometryOf, type ScrollGeometry } from '../scroll/native-chat-autoscroll'

/** Overscan by row because chat rows vary widely in height and rendering cost. */
export const NATIVE_CHAT_WINDOW_OVERSCAN = 6

export function useNativeChatTranscriptWindow({
  scrollRef,
  slots,
  isVisible,
  revealIndex,
  newRowsMarkerIndex,
  unfoldedForFind = false,
  typography = DEFAULT_ROW_TYPOGRAPHY,
  transcriptKey
}: {
  scrollRef: React.RefObject<HTMLDivElement | null>
  slots: readonly NativeChatTranscriptSlot[]
  isVisible: boolean
  /** Slot the transcript was asked to reveal, or -1. */
  revealIndex: number
  /** Slot drawing the "New" marker, or -1. */
  newRowsMarkerIndex?: number
  unfoldedForFind?: boolean
  /** Chat text scale; gap scales with the text size. */
  typography?: NativeChatRowTypography
  /** Identifies the chat/transcript shown; changing it swaps kept heights and resets measurements. */
  transcriptKey?: string
}): NativeChatTranscriptWindow {
  const [programmaticScrollMarks] = useState(createProgrammaticScrollMarks)
  const pendingApplicationGeometryRef = useRef<ScrollGeometry | null>(null)
  const virtualizerScrollOffset = useRef<(() => number | null | undefined) | null>(null)
  const { scrollMargin, sizerRef } = useNativeChatScrollMargin({
    scrollRef,
    isVisible,
    programmaticScrollMarks,
    scrollOffset: virtualizerScrollOffset
  })
  const readerTakeoverFrameRef = useRef<number | null>(null)
  // Keep measured offsets through content-only growth to preserve the end anchor; rebuild only on structural changes.
  const { keySlots, itemKeys, newKeys, estimateSize } = useNativeChatItemLayout(
    slots,
    useNativeChatDisclosureReader(transcriptKey)
  )
  const getItemKey = useCallback((index: number) => itemKeys[index] ?? index, [itemKeys])
  const windowRange = useNativeChatWindowRange(
    slots.length,
    revealIndex,
    newRowsMarkerIndex,
    transcriptKey
  )
  const scaledGapPx = NATIVE_CHAT_ROW_GAP_PX * typography.spacingScale
  const [jumpDrawnAboveState, setJumpDrawnAboveState] = useState<{
    key: string | undefined
    value: number
  }>({ key: transcriptKey, value: 0 })
  const jumpDrawnAbovePx = jumpDrawnAboveState.key === transcriptKey ? jumpDrawnAboveState.value : 0
  const setJumpDrawnAbovePx = useCallback(
    (px: number) =>
      setJumpDrawnAboveState((previous) => nextKeyedTranscriptState(previous, transcriptKey, px)),
    [transcriptKey]
  )
  const { kept, keepRows, initialMeasurementsCache, swapping } = useNativeChatKeptRowSizesState(
    typography.spacingScale,
    transcriptKey
  )
  const scrollToFn = useMemo(
    () =>
      createLiveScrollToFn(programmaticScrollMarks, (element) => {
        pendingApplicationGeometryRef.current = geometryOf(element)
      }),
    [programmaticScrollMarks]
  )
  const virtualizerRef = useRef<Virtualizer<HTMLDivElement, Element> | null>(null)
  // Declared before the virtualizer's own layout effect, to run before it.
  useLayoutEffect(() => {
    if (virtualizerRef.current) {
      noteReaderTravel(virtualizerRef.current)
    }
  })
  // Keep offscreen sizes as estimates through reflows; ResizeObserver refreshes mounted rows.
  const virtualizer = useVirtualizer({
    count: slots.length,
    getScrollElement: () => scrollRef.current,
    observeElementOffset: observeLiveOffset,
    estimateSize,
    getItemKey,
    initialMeasurementsCache,
    measureElement: measureNativeChatRowElement,
    rangeExtractor: windowRange.rangeExtractor,
    overscan: NATIVE_CHAT_WINDOW_OVERSCAN,
    gap: scaledGapPx,
    scrollMargin,
    scrollPaddingStart: jumpDrawnAbovePx, // A jump's row drawn above its top lands by its first line.
    // A hidden pane has no boxes to measure; retain its last visible row sizes.
    useCachedMeasurements: !isVisible,
    // End anchoring measures incoming rows before their kept heights are seeded on a swap.
    anchorTo: swapping ? 'start' : 'end',
    followOnAppend: false,
    // Distances are nonnegative: disable geometry-only resize pinning, retaining prepend anchoring.
    scrollEndThreshold: -1,
    // Route measurement/prepend writes through one adapter to track scroll provenance.
    scrollToFn
  })
  // Right after the virtualizer's landing: the effects below may write a position of their own.
  useLayoutEffect(() => markLayoutCommitted(virtualizer))
  syncVirtualizerKeptRowSizesOnSwap(virtualizer, transcriptKey, kept)
  const virtualItems = windowRange.items(
    virtualizer,
    isVisible && !unfoldedForFind && revealIndex < 0
  )
  useLayoutEffect(() => {
    virtualizerRef.current = virtualizer
    virtualizerScrollOffset.current = () => virtualizer.scrollOffset
  }, [virtualizer])
  useNativeChatKeptRowSizesEffects({
    kept,
    keepRows,
    transcriptKey,
    virtualizer,
    virtualItems
  })
  const finishReaderTakeover = useCallback(() => {
    if (readerTakeoverFrameRef.current !== null) {
      window.cancelAnimationFrame(readerTakeoverFrameRef.current)
      readerTakeoverFrameRef.current = null
    }
  }, [])
  useEffect(() => finishReaderTakeover, [finishReaderTakeover])

  useNativeChatRetiredMeasurements(itemKeys, virtualizer, transcriptKey)

  const { alignToViewportTop, isAlignPending, endAlign, isAlignHeld, pinsGrowth, releaseEndPin } =
    useNativeChatViewportAlign({
      scrollRef,
      virtualizer,
      finishReaderTakeover,
      programmaticScrollMarks,
      holdJumpDrawnAbove: setJumpDrawnAbovePx,
      itemKeys,
      isVisible,
      transcriptKey
    })
  useNativeChatFallbackAnchor({
    itemKeys,
    scrollRef,
    virtualizer,
    isVisible,
    isAlignPending,
    endAlign
  })

  // Compensate any resize of a row entirely above the reader, in either scroll direction, except a jump target's first measurement; preserve landed jumps.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
    // First: it notes how far the reader scrolled before any correction moves the offset.
    const isReaderAway = readerMovedBeforeCommit(instance)
    if (pinsGrowth(item, instance)) {
      return true
    }
    if (isReaderAway) {
      return false
    }
    if (instance.itemSizeCache.has(item.key)) {
      return isRowAboveReader(item, instance)
    }
    // Only guessed so far, so nobody has read it: one crossing the view's top moves what is below it.
    return item.index !== revealIndex && item.start < readerScrollOffset(instance)
  }

  const hasSlots = slots.length > 0
  const scrollToEnd = useCallback(() => {
    const container = scrollRef.current
    if (!isVisible || !container) {
      return
    }
    finishReaderTakeover()
    endAlign()
    // Without windowed rows the virtualizer sees zero height, but unwindowed failure rows may still fill the container.
    if (virtualizer.scrollElement && hasSlots) {
      virtualizer.scrollToEnd({ behavior: 'auto' })
      return
    }
    // Use document bottom until layout/windowed rows give the virtualizer a real end target.
    const previous = container.scrollTop
    container.scrollTop = container.scrollHeight
    if (container.scrollTop !== previous) {
      programmaticScrollMarks.mark(container.scrollTop)
    }
  }, [
    endAlign,
    finishReaderTakeover,
    hasSlots,
    isVisible,
    programmaticScrollMarks,
    scrollRef,
    virtualizer
  ])

  const restoreScrollOffset = useCallback(
    (offset: number) => {
      const container = scrollRef.current
      if (!isVisible || !container) {
        return
      }
      finishReaderTakeover()
      endAlign()
      if (virtualizer.scrollElement) {
        virtualizer.scrollToOffset(offset, { behavior: 'auto' })
        return
      }
      const previous = container.scrollTop
      container.scrollTop = offset
      if (container.scrollTop !== previous) {
        programmaticScrollMarks.mark(container.scrollTop)
      }
    },
    [endAlign, finishReaderTakeover, isVisible, programmaticScrollMarks, scrollRef, virtualizer]
  )

  const consumeProgrammaticScroll = useCallback(
    (event: Event): boolean => {
      const container = scrollRef.current
      if (!container) {
        return false
      }
      return programmaticScrollMarks.consume(
        event,
        container.scrollTop,
        Math.max(0, container.scrollHeight - container.clientHeight)
      )
    },
    [programmaticScrollMarks, scrollRef]
  )

  const reconcileReaderScroll = useCallback(
    (isTakingOver: boolean) => {
      const container = scrollRef.current
      if (
        !container ||
        !virtualizer.scrollElement ||
        (!isTakingOver && readerTakeoverFrameRef.current === null)
      ) {
        return
      }
      endAlign()
      virtualizer.scrollToOffset(container.scrollTop, { behavior: 'auto' })
      if (readerTakeoverFrameRef.current !== null) {
        return
      }
      // Rebase applies next frame; replace its target until then so every takeover gesture wins.
      readerTakeoverFrameRef.current = window.requestAnimationFrame(() => {
        readerTakeoverFrameRef.current = null
      })
    },
    [endAlign, scrollRef, virtualizer]
  )

  // Release the virtualizer’s held jump target so later measurements cannot undo reader movement.
  const cancelAlign = useCallback(() => {
    if (isAlignHeld()) {
      reconcileReaderScroll(true)
    }
  }, [isAlignHeld, reconcileReaderScroll])
  const restoreFindAnchor = useNativeChatRestoreFindAnchor({
    slots: keySlots,
    scrollRef,
    virtualizer,
    alignToViewportTop,
    restoreScrollOffset
  })

  const takePendingApplicationGeometry = useCallback((): ScrollGeometry | null => {
    const geometry = pendingApplicationGeometryRef.current
    pendingApplicationGeometryRef.current = null
    return geometry
  }, [])

  return {
    newKeys,
    virtualItems,
    visibleRange: virtualizer.range,
    totalSize: virtualizer.getTotalSize(),
    scrollMargin,
    sizerRef,
    measureRow: useNativeChatRowMeasure(virtualizer, isVisible),
    alignToViewportTop,
    isAlignPending,
    cancelAlign,
    releaseEndPin,
    scrollToEnd,
    restoreScrollOffset,
    markProgrammaticScroll: programmaticScrollMarks.mark,
    consumeProgrammaticScroll,
    takePendingApplicationGeometry,
    reconcileReaderScroll,
    restoreFindAnchor,
    unfoldedForFind
  }
}
