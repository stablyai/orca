import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent } from 'react-native'
import {
  distanceFromTail,
  isAtTail,
  type MobileScrollTailMetrics
} from '../../session/native-chat/transcript/viewport/use-mobile-native-chat-tail-follow'
import { useBotItemRevealOptionsAtBottom } from './bot-item-reveal-options-preference'
import type { useBotItemActivityFollow } from './use-bot-item-activity-follow'
import type { useBotItemPageTitleScroll } from './use-bot-item-page-title-scroll'

const BOTTOM_REVEAL_SLOP = 80

/** Whether a measured page already fits in the viewport without scrolling. */
export function botItemFitsWithoutScrolling(contentHeight: number, viewHeight: number): boolean {
  return viewHeight > 0 && contentHeight > 0 && contentHeight - viewHeight <= BOTTOM_REVEAL_SLOP
}

/** Keeps an item's quick-reply card folded to its strip until the reader reaches the bottom,
 *  the page fits without scrolling, or the reader expands it manually. */
export function useBotItemRevealAtBottom({
  enabled,
  itemKey,
  askId
}: {
  enabled: boolean
  /** The item on its host; switching items resets both reveal state and cached dimensions. */
  itemKey: string
  /** The active waiting ask; a new ask on the same item resets reveal state. */
  askId: string | null
}) {
  const scopeKey = `${itemKey}\0${askId ?? ''}`
  const [state, setState] = useState<{ scopeKey: string; revealed: boolean }>(() => ({
    scopeKey,
    revealed: false
  }))
  const revealed = state.scopeKey === scopeKey ? state.revealed : false

  const scopeKeyRef = useRef(scopeKey)
  const itemKeyRef = useRef(itemKey)
  const enabledRef = useRef(enabled)
  const viewHeightRef = useRef(0)
  const contentHeightRef = useRef(0)
  const sawAboveBottomRef = useRef(false)

  const markRevealed = useCallback((targetScope: string) => {
    setState((prev) =>
      prev.scopeKey === targetScope && prev.revealed
        ? prev
        : { scopeKey: targetScope, revealed: true }
    )
  }, [])

  // Reset cached dimensions when moving to another item so stale short-item sizes cannot auto-reveal it.
  useLayoutEffect(() => {
    if (itemKeyRef.current !== itemKey) {
      itemKeyRef.current = itemKey
      viewHeightRef.current = 0
      contentHeightRef.current = 0
    }
  }, [itemKey])

  // Reset scroll observation and cached content height on each item or ask change so a new ask cannot
  // auto-reveal from the previous ask's height before its own content is measured. When the same scope
  // toggles enabled on, auto-reveal immediately if the already-measured content fits without scrolling.
  useLayoutEffect(() => {
    if (scopeKeyRef.current !== scopeKey) {
      scopeKeyRef.current = scopeKey
      contentHeightRef.current = 0
    }
    enabledRef.current = enabled
    sawAboveBottomRef.current = false
    if (
      enabled &&
      askId !== null &&
      botItemFitsWithoutScrolling(contentHeightRef.current, viewHeightRef.current)
    ) {
      markRevealed(scopeKey)
    }
  }, [scopeKey, enabled, askId, markRevealed])

  const reveal = useCallback(() => {
    markRevealed(scopeKeyRef.current)
  }, [markRevealed])

  const checkFits = useCallback(() => {
    if (
      enabledRef.current &&
      botItemFitsWithoutScrolling(contentHeightRef.current, viewHeightRef.current)
    ) {
      markRevealed(scopeKeyRef.current)
    }
  }, [markRevealed])

  const recordLayout = useCallback(
    (height: number) => {
      viewHeightRef.current = height
      checkFits()
    },
    [checkFits]
  )

  const recordContentSize = useCallback(
    (height: number) => {
      contentHeightRef.current = height
      checkFits()
    },
    [checkFits]
  )

  const recordScroll = useCallback(
    (metrics: MobileScrollTailMetrics) => {
      viewHeightRef.current = metrics.layoutMeasurement.height
      contentHeightRef.current = metrics.contentSize.height
      if (!enabledRef.current) {
        return
      }
      if (
        botItemFitsWithoutScrolling(metrics.contentSize.height, metrics.layoutMeasurement.height)
      ) {
        markRevealed(scopeKeyRef.current)
        return
      }
      if (distanceFromTail(metrics) > BOTTOM_REVEAL_SLOP) {
        sawAboveBottomRef.current = true
        return
      }
      // Reveal once the reader scrolls down into the bottom zone after reading above it.
      if (sawAboveBottomRef.current && isAtTail(metrics)) {
        markRevealed(scopeKeyRef.current)
      }
    },
    [markRevealed]
  )

  const recordUserScrollEnd = useCallback(
    (metrics: MobileScrollTailMetrics) => {
      viewHeightRef.current = metrics.layoutMeasurement.height
      contentHeightRef.current = metrics.contentSize.height
      if (!enabledRef.current) {
        return
      }
      if (isAtTail(metrics)) {
        markRevealed(scopeKeyRef.current)
      } else {
        sawAboveBottomRef.current = true
      }
    },
    [markRevealed]
  )

  return {
    deferred: enabled && askId !== null && !revealed,
    reveal,
    recordLayout,
    recordContentSize,
    recordScroll,
    recordUserScrollEnd
  }
}

/** Wires bottom-scroll quick-reply deferral into MobileBotItemPage's ScrollView handlers. */
export function useBotItemPageRevealAtBottom(
  itemKey: string,
  askId: string | null,
  jump: ReturnType<typeof useBotItemActivityFollow>,
  titleScroll: ReturnType<typeof useBotItemPageTitleScroll>
) {
  const enabled = useBotItemRevealOptionsAtBottom()
  const state = useBotItemRevealAtBottom({ enabled, itemKey, askId })
  return {
    deferred: state.deferred,
    reveal: state.reveal,
    scrollProps: {
      onContentSizeChange: (width: number, height: number) => {
        jump.onContentSizeChange(width, height)
        state.recordContentSize(height)
      },
      onLayout: (event: LayoutChangeEvent) => {
        jump.onLayout(event)
        state.recordLayout(event.nativeEvent.layout.height)
      },
      onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
        titleScroll.onScroll(event)
        state.recordScroll(event.nativeEvent)
      },
      onScrollEndDrag: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
        jump.tail.endUserDrag(event)
        state.recordUserScrollEnd(event.nativeEvent)
      },
      onMomentumScrollEnd: (event: NativeSyntheticEvent<NativeScrollEvent>) => {
        jump.tail.endMomentum(event)
        state.recordUserScrollEnd(event.nativeEvent)
      }
    },
    onJumpToTail: () => {
      jump.jumpToTail()
      state.reveal()
    }
  }
}
