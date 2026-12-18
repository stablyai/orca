// Compute the active tick after scrolling settles to avoid expensive, flickering position reports mid-scroll.

import {
  projectionBesideStreamedText,
  stageBesideStreamedText
} from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  adjacentNativeChatRailItem,
  findActiveNativeChatRailItem
} from './native-chat-active-rail-item'
import { ALIGN_ARRIVED_PX } from '../scroll/native-chat-autoscroll'
import {
  buildNativeChatRailItems,
  mergeNativeChatRailOutline,
  NATIVE_CHAT_RAIL_MAX_TICKS,
  nativeChatRailPreviewTurn,
  nativeChatRailTickCapacity,
  nativeChatRailTurnReply,
  type NativeChatRailItem,
  type NativeChatRailOutlineEntry,
  type NativeChatRailTurnRows
} from './native-chat-message-rail-items'
import type { NativeChatTranscriptSlot } from '../../conversation/slots/native-chat-transcript-slots'
import type { NativeChatTranscriptWindow } from '../virtualization/native-chat-transcript-window-types'

export const NATIVE_CHAT_RAIL_IDLE_MS = 120

/** Hide the rail in narrow panes where its preview would cover the transcript. */
export const NATIVE_CHAT_RAIL_MIN_WIDTH_PX = 512

export type NativeChatMessageRailState = {
  /** Every prompt the rail knows, loaded or outline-only; ticks sample these and the list shows them. */
  items: readonly NativeChatRailItem[]
  /** More prompts than the pane has ticks for: hovering the rail lists them instead of previewing one. */
  listMode: boolean
  /** Ticks the list pane's height allows; longer threads are sampled down to this. */
  maxTicks: number
  activeId: string | null
  adjacentItem: (direction: -1 | 1, pendingId: string | null) => NativeChatRailItem | undefined
  /** Light a tick now, ahead of the scroll that is taking the reader to it. */
  onActivate: (id: string) => void
  visible: boolean
  previewId: string | null
  focusId: string | null
  /** Keep the focused item’s tick mounted so arrow keys can reach unsampled messages. */
  onFocusItem: (id: string | null) => void
  /** Reply to the previewed turn, including streaming text; empty without a reply. */
  previewReply: string
  onPreview: (id: string | null) => void
}

export function useNativeChatMessageRail({
  scrollRef,
  slots,
  turnRows,
  virtualItems,
  outline = null
}: {
  scrollRef: React.RefObject<HTMLDivElement | null>
  slots: readonly NativeChatTranscriptSlot[]
  /** The rows the slots were built from, for the previewed turn's reply. */
  turnRows: NativeChatRailTurnRows
  virtualItems: NativeChatTranscriptWindow['virtualItems']
  /** User messages older than the loaded window; null when none are known. */
  outline?: readonly NativeChatRailOutlineEntry[] | null
}): NativeChatMessageRailState {
  const [activeId, setActiveId] = useState<string | null>(null)
  const [wideEnough, setWideEnough] = useState(true)
  const [maxTicks, setMaxTicks] = useState(NATIVE_CHAT_RAIL_MAX_TICKS)

  const previousItemsRef = useRef<readonly NativeChatRailItem[]>([])
  // Rail rows are the user's prompts, which streamed reply text never changes.
  const laidOut = stageBesideStreamedText(slots)
  // Rebuilt only when the slots change: scroll and range renders reuse the last build.
  const loadedItems = useMemo(
    () => buildNativeChatRailItems(laidOut, previousItemsRef.current),
    [laidOut]
  )
  // Written after commit so a discarded render cannot become the next one's baseline.
  useEffect(() => {
    previousItemsRef.current = loadedItems
  }, [loadedItems])
  const items = useMemo(
    () => mergeNativeChatRailOutline(outline, loadedItems),
    [outline, loadedItems]
  )

  // Read fresh per-frame arrays through refs so scroll listeners and idle timers stay subscribed.
  const virtualItemsRef = useRef(virtualItems)
  virtualItemsRef.current = virtualItems
  const slotsRef = useRef(slots)
  slotsRef.current = slots
  // Keep a clicked tick lit at its settled row offset; clamped jumps cannot place the row at the fold.
  const clickedRef = useRef<{ id: string; scrollTop: number; offset: number | null } | null>(null)

  const readActiveId = useCallback(() => {
    const element = scrollRef.current
    if (!element) {
      return
    }
    const clicked = clickedRef.current
    if (clicked !== null) {
      const top = element.scrollTop
      const slotIndex = previousItemsRef.current.find((item) => item.id === clicked.id)?.slotIndex
      const row = virtualItemsRef.current.find((item) => item.index === slotIndex)
      if (row && row.end > top && row.start < top + element.clientHeight) {
        if (clicked.offset == null) {
          clicked.offset = row.start - top
        }
        if (Math.abs(row.start - top - clicked.offset) <= ALIGN_ARRIVED_PX) {
          return
        }
      }
      clickedRef.current = null
    }
    setActiveId((previous) =>
      findActiveNativeChatRailItem({
        slots: slotsRef.current,
        ticks: previousItemsRef.current,
        virtualItems: virtualItemsRef.current,
        scrollTop: element.scrollTop,
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
        previousActiveId: previous
      })
    )
  }, [scrollRef])

  const idleTimerRef = useRef<number | null>(null)
  const scheduleRead = useCallback(() => {
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current)
    }
    idleTimerRef.current = window.setTimeout(() => {
      idleTimerRef.current = null
      readActiveId()
    }, NATIVE_CHAT_RAIL_IDLE_MS)
  }, [readActiveId])

  useEffect(() => {
    const element = scrollRef.current
    if (!element) {
      return
    }
    scheduleRead()
    element.addEventListener('scroll', scheduleRead, { passive: true })
    return () => {
      element.removeEventListener('scroll', scheduleRead)
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current)
        idleTimerRef.current = null
      }
    }
    // Per-render dependencies would cancel idle timers on streaming frames and prevent settlement.
  }, [scheduleRead, scrollRef])

  // Prompt changes need a read without waiting for scroll; in-flight jumps wait until settled.
  useEffect(() => {
    if (clickedRef.current?.offset !== null) {
      readActiveId()
    }
  }, [items, readActiveId])

  // CSS @container owns transcript horizontal padding; measure only sizes the rail overlay.
  useLayoutEffect(() => {
    const element = scrollRef.current
    if (!element || typeof ResizeObserver === 'undefined') {
      return
    }
    // Unrounded content width, as the CSS container query sees it: clientWidth rounds 511.5 up to 512.
    const measure = (contentWidth?: number): void => {
      if (element.clientWidth <= 0 || element.clientHeight <= 0) {
        return
      }
      const width =
        contentWidth ??
        element.getBoundingClientRect().width - (element.offsetWidth - element.clientWidth)
      setWideEnough(width >= NATIVE_CHAT_RAIL_MIN_WIDTH_PX)
      setMaxTicks(nativeChatRailTickCapacity(element.clientHeight))
    }
    measure()
    const observer = new ResizeObserver((entries) =>
      flushSync(() => measure(entries[0]?.contentRect.width))
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [scrollRef])

  const [previewId, setPreviewId] = useState<string | null>(null)
  const [focusId, setFocusId] = useState<string | null>(null)
  // Jumps that do not move the view fire no scroll event; schedule their landing read here.
  const onActivate = useCallback(
    (id: string) => {
      clickedRef.current = { id, scrollTop: scrollRef.current?.scrollTop ?? 0, offset: null }
      setActiveId(id)
      scheduleRead()
    },
    [scheduleRead, scrollRef]
  )
  // The hovered turn is found on the saved rows, then its reply read from the newest rows within it.
  const savedRows = projectionBesideStreamedText(turnRows.messages)
  const { turnKeys } = turnRows
  const previewTurn = useMemo(
    () =>
      previewId === null
        ? null
        : nativeChatRailPreviewTurn({ messages: savedRows, turnKeys }, items, previewId),
    [previewId, savedRows, turnKeys, items]
  )
  const previewReply = useMemo(
    () => (previewTurn === null ? '' : nativeChatRailTurnReply(turnRows, previewTurn)),
    [previewTurn, turnRows]
  )

  return useMemo<NativeChatMessageRailState>(
    () => ({
      items,
      listMode: items.length > maxTicks,
      maxTicks,
      activeId,
      adjacentItem(direction, pendingId) {
        const viewport = scrollRef.current
        if (!viewport) {
          return
        }
        return adjacentNativeChatRailItem({
          items,
          virtualItems: virtualItemsRef.current,
          viewport,
          direction,
          pendingId,
          landed: clickedRef.current
        })
      },
      onActivate,
      visible: wideEnough && items.length > 0,
      previewId,
      previewReply,
      onPreview: setPreviewId,
      focusId,
      onFocusItem: setFocusId
    }),
    [items, activeId, onActivate, scrollRef, wideEnough, maxTicks, previewId, previewReply, focusId]
  )
}
