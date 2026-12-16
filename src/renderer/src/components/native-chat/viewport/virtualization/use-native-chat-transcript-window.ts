// Virtualizer owns row anchoring (the fallback anchor covers rows it drops); scroll hook owns follow intent. Use container coordinates and never reattach a parked reader from geometry alone.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { elementScroll, useVirtualizer } from '@tanstack/react-virtual'
import { createProgrammaticScrollMarks } from '@/lib/list-interaction/virtualized-scrolling/programmatic-scroll-marks'
import {
  NATIVE_CHAT_ROW_GAP_PX,
  type NativeChatRowTypography,
  DEFAULT_ROW_TYPOGRAPHY
} from './native-chat-row-height-estimate'
import { useNativeChatRowMeasure } from './use-native-chat-row-measure'
import { useNativeChatWindowKeys } from './use-native-chat-window-keys'
import { useNativeChatRestoreFindAnchor } from '../find/use-native-chat-restore-find-anchor'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import { useNativeChatViewportAlign } from './use-native-chat-viewport-align'
import type { NativeChatTranscriptWindow } from './native-chat-transcript-window-types'
import { useNativeChatScrollMargin } from './use-native-chat-scroll-margin'
import { useNativeChatRetiredMeasurements } from './use-native-chat-retired-measurements'
import {
  useNativeChatWindowRange,
  measureNativeChatRowElement,
  mermaidDiagramCountChanged,
  rowWidthChanged,
  syncVirtualizerKeptRowSizesOnSwap,
  useNativeChatKeptRowSizesEffects,
  useNativeChatKeptRowSizesState
} from './use-native-chat-kept-row-sizes'
import { useNativeChatFallbackAnchor } from './use-native-chat-fallback-anchor'
import { nextKeyedTranscriptState, type KeyedTranscriptState } from '../keyed-transcript-state'
import { geometryOf, type ScrollGeometry } from '../scroll/native-chat-autoscroll'

/** Overscan by row because chat rows vary widely in height and rendering cost. */
export const NATIVE_CHAT_WINDOW_OVERSCAN = 6

const FALLBACK_ROW_PX = 48

export function useNativeChatTranscriptWindow({
  scrollRef,
  slots,
  showOlderHistory = false,
  isVisible,
  revealIndex,
  newRowsMarkerIndex,
  unfoldedForFind = false,
  typography = DEFAULT_ROW_TYPOGRAPHY,
  transcriptKey
}: {
  scrollRef: React.RefObject<HTMLDivElement | null>
  slots: readonly NativeChatTranscriptSlot[]
  showOlderHistory?: boolean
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
  const { scrollMargin, sizerRef, syncHistoryInset } = useNativeChatScrollMargin({
    scrollRef,
    isVisible,
    programmaticScrollMarks,
    scrollOffset: virtualizerScrollOffset
  })
  const readerTakeoverFrameRef = useRef<number | null>(null)
  const { keySlots, itemKeys, getItemKey, hasPendingScrollWrite } = useNativeChatWindowKeys(slots)
  const estimateSize = useCallback(
    (index: number) => slots[index]?.estimatedHeight ?? FALLBACK_ROW_PX,
    [slots]
  )
  const windowRange = useNativeChatWindowRange(
    slots.length,
    revealIndex,
    newRowsMarkerIndex,
    transcriptKey
  )
  // CSS rounds each spacer independently. Use the same gap for drawn and virtual rows.
  const scaledGapPx = Math.round(NATIVE_CHAT_ROW_GAP_PX * typography.spacingScale)
  const [inset, setInset] = useState<KeyedTranscriptState<number>>({ key: transcriptKey, value: 0 })
  const jumpDrawnAbovePx = inset.key === transcriptKey ? inset.value : 0
  const setJumpDrawnAbovePx = useCallback(
    (px: number) => setInset((previous) => nextKeyedTranscriptState(previous, transcriptKey, px)),
    [transcriptKey]
  )
  const { kept, keepRows, initialMeasurementsCache, swapping } = useNativeChatKeptRowSizesState(
    typography.spacingScale,
    transcriptKey
  )
  // Keep offscreen sizes as estimates through reflows; ResizeObserver refreshes mounted rows.
  const virtualizer = useVirtualizer({
    count: slots.length,
    getScrollElement: () => scrollRef.current,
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
    scrollToFn: (offset, options, instance) => {
      const element = instance.scrollElement
      const previous = element?.scrollTop
      elementScroll(offset, options, instance)
      // Capture actual clamped landing before later content growth changes the height; the scroll event arrives asynchronously.
      const landing = element?.scrollTop
      if (element && previous !== undefined && landing !== undefined && landing !== previous) {
        programmaticScrollMarks.mark(landing)
        pendingApplicationGeometryRef.current = geometryOf(element)
      }
    }
  })
  syncVirtualizerKeptRowSizesOnSwap(virtualizer, transcriptKey, kept)
  const keepReader = isVisible && !unfoldedForFind && revealIndex < 0
  const virtualItems = windowRange.items(virtualizer, keepReader)
  useLayoutEffect(() => {
    virtualizerScrollOffset.current = () => virtualizer.scrollOffset
    syncHistoryInset(showOlderHistory)
  }, [virtualizer, syncHistoryInset, showOlderHistory])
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

  useNativeChatRetiredMeasurements({ itemKeys, virtualizer, transcriptKey })

  const {
    alignToViewportTop,
    isAlignPending,
    endAlign,
    isAlignHeld,
    pinsEndGrowth,
    releaseEndPin
  } = useNativeChatViewportAlign({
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

  // Compensate rows above the reader, excluding visible/first jump-target measurements, unseen scroll writes and backward-reader scrolling (except a diagram swapping with its source or a row reflowing at a new width); preserve landed jumps.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
    const offset = instance.scrollOffset ?? 0
    if (hasPendingScrollWrite(instance, scrollRef.current)) {
      return false
    }
    if (pinsEndGrowth(item.index, instance.measurementsCache)) {
      return true
    }
    return (
      !(item.index === revealIndex && !instance.itemSizeCache.has(item.key)) &&
      item.end <= offset &&
      (instance.scrollDirection !== 'backward' ||
        !instance.itemSizeCache.has(item.key) ||
        isAlignHeld() ||
        mermaidDiagramCountChanged(instance, item.key) ||
        rowWidthChanged(instance, item.key))
    )
  }

  const scrollToEnd = useCallback(() => {
    const container = scrollRef.current
    if (!isVisible || !container) {
      return
    }
    finishReaderTakeover()
    endAlign()
    // Without windowed rows the virtualizer sees zero height, but unwindowed failure rows may still fill the container.
    if (virtualizer.scrollElement && slots.length > 0) {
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
    isVisible,
    programmaticScrollMarks,
    scrollRef,
    slots.length,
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

  const readerInput = useRef(0)
  // Release the virtualizer’s held jump target so later measurements cannot undo reader movement.
  const cancelAlign = useCallback(() => {
    readerInput.current += 1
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

  const width = virtualizer.scrollRect?.width ?? 0
  const viewportOffset = virtualizer.scrollOffset ?? 0
  return {
    virtualItems,
    viewport: { isVisible, typography, width, offset: viewportOffset },
    readerInputVersion: () => readerInput.current,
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
