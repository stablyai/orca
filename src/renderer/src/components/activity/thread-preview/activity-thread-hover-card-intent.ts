import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type React from 'react'
import {
  cancelDeferredHandoff,
  cancelHandoff,
  cardInUse,
  endCrossing,
  forgetCard,
  holdsSelection,
  holdCard,
  opensAtOnce,
  showCard,
  startCrossing,
  takePending,
  waitForCrossing,
  waitForHeldCard,
  type RowCard
} from './hover-card-handoff'
import { useRowScrollWatch } from './use-row-scroll-watch'

/** From the pointer reaching a row to its card opening; moving within the row doesn't restart it. */
export const HOVER_CARD_OPEN_DELAY_MS = 600
/** To cross from an open card back to its row. */
export const HOVER_CARD_CLOSE_GRACE_MS = 100
// The progress line waits this long so crossing rows doesn't flash it.
const PROGRESS_DELAY_MS = 150

// Module-level so a row that slides under a still pointer compares against what the previous row saw.
let lastPointerPosition: { x: number; y: number } | null = null

// Scroll-induced hover events at unchanged coordinates are not intent to peek; require real pointer movement.
function recordPointerMove(x: number, y: number): boolean {
  const moved = lastPointerPosition?.x !== x || lastPointerPosition?.y !== y
  lastPointerPosition = { x, y }
  return moved
}

function isKeyboardFocus(target: EventTarget): boolean {
  return target instanceof Element && target.matches(':focus-visible')
}

export function isRowControl(target: EventTarget): boolean {
  return target instanceof Element && target.closest('[data-activity-thread-control]') !== null
}

/** React bubbles a nested card's events here through its portal, but the pointer isn't on this row. */
function isOnRow(event: React.SyntheticEvent<HTMLElement>): boolean {
  return event.target instanceof Node && event.currentTarget.contains(event.target)
}

type OpenTimers = { progress: number; open: number }

/** Owns opening and what happens when the pointer leaves the row; Radix owns closing from the card. */
export function useActivityThreadHoverCardIntent({
  open,
  heldOpen = false,
  onOpenChange,
  pointerOpenMode,
  enabled = true
}: {
  open: boolean
  heldOpen?: boolean
  onOpenChange: (open: boolean) => void
  /** A group can own the handoff between its cards instead of sharing the rows'. */
  pointerOpenMode?: 'rest' | 'immediate'
  enabled?: boolean
}) {
  const [resting, setResting] = useState(false)
  const triggerRef = useRef<HTMLElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const openTimersRef = useRef<OpenTimers | null>(null)
  // After a press or a dismissal the pointer must leave and come back.
  const dismissedRef = useRef(false)
  // A card closed by a press or scroll doesn't make the next one open at once.
  const closesColdRef = useRef(false)
  const latestRef = useRef({ open, onOpenChange, pointerOpenMode, enabled })
  useLayoutEffect(() => {
    latestRef.current = { open, onOpenChange, pointerOpenMode, enabled }
  })
  const clearOpenTimers = useCallback(() => {
    const timers = openTimersRef.current
    if (timers) {
      window.clearTimeout(timers.progress)
      window.clearTimeout(timers.open)
      openTimersRef.current = null
    }
  }, [])

  const isScrollWatchNeeded = useCallback(
    () => latestRef.current.open || openTimersRef.current !== null,
    []
  )
  const closeForScroll = useCallback(() => {
    clearOpenTimers()
    setResting(false)
    if (latestRef.current.open) {
      cancelDeferredHandoff()
      closesColdRef.current = true
      latestRef.current.onOpenChange(false)
    }
  }, [clearOpenTimers])
  const syncScrollWatch = useRowScrollWatch(triggerRef, isScrollWatchNeeded, closeForScroll)

  const [card] = useState<RowCard>(() => ({
    node: () => contentRef.current,
    close: () => latestRef.current.onOpenChange(false),
    cancelPending: () => {
      if (openTimersRef.current) {
        clearOpenTimers()
        setResting(false)
        syncScrollWatch()
      }
    }
  }))

  useLayoutEffect(() => {
    return open && heldOpen ? holdCard(card) : undefined
  }, [card, open, heldOpen])

  const openNow = useCallback(() => {
    card.cancelPending()
    if (latestRef.current.enabled) {
      latestRef.current.onOpenChange(true)
    }
  }, [card])

  const openOrWait = useCallback(() => {
    if (cardInUse()) {
      return
    }
    if (opensAtOnce()) {
      openNow()
      return
    }
    takePending(card)
    openTimersRef.current = {
      progress: window.setTimeout(() => setResting(true), PROGRESS_DELAY_MS),
      open: window.setTimeout(openNow, HOVER_CARD_OPEN_DELAY_MS)
    }
    syncScrollWatch()
  }, [card, openNow, syncScrollWatch])

  const cancelPendingOpen = useCallback(() => {
    card.cancelPending()
    cancelHandoff(card)
  }, [card])

  useEffect(() => {
    if (!enabled) {
      cancelPendingOpen()
    }
  }, [enabled, cancelPendingOpen])

  // Before paint, so two rows' cards never show together.
  useLayoutEffect(() => {
    syncScrollWatch()
    if (!open) {
      return
    }
    const recordClose = showCard(card, latestRef.current.pointerOpenMode === undefined)
    return () => {
      recordClose(closesColdRef.current)
      closesColdRef.current = false
    }
  }, [open, card, syncScrollWatch])

  useEffect(
    () => () => {
      clearOpenTimers()
      cancelHandoff(card)
      forgetCard(card)
    },
    [card, clearOpenTimers]
  )

  const closeForPointer = useCallback(() => {
    if (latestRef.current.open && !holdsSelection(contentRef.current)) {
      latestRef.current.onOpenChange(false)
    }
  }, [])

  // A row's own control takes over from its card; coming off the control brings the card back.
  const dismissForControl = useCallback(() => {
    cancelPendingOpen()
    if (latestRef.current.open) {
      latestRef.current.onOpenChange(false)
    }
  }, [cancelPendingOpen])

  const dismissForPress = useCallback(() => {
    cancelPendingOpen()
    dismissedRef.current = true
    if (latestRef.current.open) {
      closesColdRef.current = true
      latestRef.current.onOpenChange(false)
    }
  }, [cancelPendingOpen])

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (isOnRow(event)) {
        dismissForPress()
      }
    },
    [dismissForPress]
  )

  const onRadixOpenChange = useCallback(
    (next: boolean) => {
      // Radix may cancel closing when re-entering the card, but only intent may open it.
      if (!next && latestRef.current.open) {
        cancelPendingOpen()
        dismissedRef.current = true
        latestRef.current.onOpenChange(false)
      }
    },
    [cancelPendingOpen]
  )

  const onPointerEnter = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      triggerRef.current = event.currentTarget
      dismissedRef.current = false
      endCrossing(card)
      if (isRowControl(event.target)) {
        dismissForControl()
      }
    },
    [card, dismissForControl]
  )

  const onPointerOver = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (isRowControl(event.target)) {
        dismissForControl()
      }
    },
    [dismissForControl]
  )

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (event.pointerType === 'touch' || !isOnRow(event)) {
        return
      }
      if (event.buttons !== 0) {
        dismissForPress()
        return
      }
      const moved = recordPointerMove(event.clientX, event.clientY)
      if (isRowControl(event.target)) {
        dismissForControl()
        return
      }
      const { open, enabled } = latestRef.current
      if (!moved || !enabled || open || openTimersRef.current || dismissedRef.current) {
        return
      }
      triggerRef.current = event.currentTarget
      if (waitForHeldCard(card, openNow)) {
        return
      }
      if (latestRef.current.pointerOpenMode === 'immediate') {
        openNow()
      } else if (!waitForCrossing(card, openOrWait)) {
        openOrWait()
      }
    },
    [card, dismissForControl, dismissForPress, openNow, openOrWait]
  )

  const onPointerLeave = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      cancelPendingOpen()
      dismissedRef.current = false
      if (event.pointerType === 'touch' || !latestRef.current.open) {
        return
      }
      // Closing is decided here; Radix's delayed close could hit a card reopened meanwhile.
      event.preventDefault()
      const content = contentRef.current
      if (!content) {
        closeForPointer()
        return
      }
      startCrossing(
        card,
        { row: event.currentTarget, content, leave: event.nativeEvent },
        closeForPointer
      )
    },
    [cancelPendingOpen, card, closeForPointer]
  )

  const onFocus = useCallback(
    (event: React.FocusEvent<HTMLElement>) => {
      triggerRef.current = event.currentTarget
      if (isRowControl(event.target)) {
        dismissForControl()
        return
      }
      if (!isOnRow(event) || !isKeyboardFocus(event.target) || latestRef.current.open) {
        return
      }
      cancelPendingOpen()
      if (!waitForHeldCard(card, openNow)) {
        openNow()
      }
    },
    [cancelPendingOpen, card, dismissForControl, openNow]
  )

  return {
    resting,
    contentRef,
    onOpenChange: onRadixOpenChange,
    triggerHandlers: {
      onPointerEnter,
      onPointerOver,
      onPointerMove,
      onPointerLeave,
      onPointerDown,
      onFocus,
      onBlur: cancelPendingOpen
    }
  }
}
