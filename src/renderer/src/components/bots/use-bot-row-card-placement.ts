import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { inRowCardGraceArea, type Point } from './bot-row-card-grace'
import { isKeyboardNavigationFocus, trackKeyboardNavigation } from './keyboard-navigation-focus'

/** The right sidebar's panel; a row's card opens outside its left edge. */
const SIDE_PANEL = '[data-right-sidebar-panel]'
/** Between the card's right edge and the panel's left edge. */
const PANEL_GAP = 8
/** The `row-details` card's width (`w-64`). */
const ROW_CARD_WIDTH = 256
/** Between a card below its row and the row. */
const ROW_GAP = 4

function overAnotherTrigger(target: EventTarget | null, row: HTMLElement): boolean {
  const trigger = target instanceof Element && target.closest('[data-slot=hover-card-trigger]')
  return Boolean(trigger && trigger !== row)
}

function trackPointerInGap(
  onMove: (event: PointerEvent) => void,
  onWindowExit: () => void
): () => void {
  document.addEventListener('pointermove', onMove, { capture: true, passive: true })
  const root = document.documentElement
  root.addEventListener('pointerleave', onWindowExit)
  return () => {
    root.removeEventListener('pointerleave', onWindowExit)
    document.removeEventListener('pointermove', onMove, true)
  }
}

/** `cardWidth`: the card variant's own width, the room it needs beside the panel. Without that room the
 *  card opens below its row instead, so it never covers the row's own actions. */
export function useBotRowCardPlacement(cardWidth: number = ROW_CARD_WIDTH) {
  const triggerNode = useRef<HTMLElement | null>(null)
  const cardNode = useRef<HTMLElement | null>(null)
  const [open, setOpen] = useState(false)
  const [below, setBelow] = useState(false)
  const [scrolls, setScrolls] = useState(false)
  const [sideOffset, setSideOffset] = useState(PANEL_GAP)
  const [maxWidth, setMaxWidth] = useState<number>()
  useEffect(trackKeyboardNavigation, [])
  useLayoutEffect(() => {
    const trigger = triggerNode.current
    const panel = trigger?.closest(SIDE_PANEL)
    if (!open || !trigger) {
      return
    }
    if (!panel) {
      setBelow(false)
      setSideOffset(PANEL_GAP)
      setMaxWidth(undefined)
      return
    }
    const row = trigger.parentElement ?? trigger
    const measure = (): void => {
      const left = panel.getBoundingClientRect().left
      const room = left - 2 * PANEL_GAP
      const box = trigger.getBoundingClientRect()
      if (room < cardWidth) {
        // Clear of the row whichever way it flips at the window's bottom.
        const rowBox = row.getBoundingClientRect()
        setBelow(true)
        setSideOffset(Math.max(0, rowBox.bottom - box.bottom, box.top - rowBox.top) + ROW_GAP)
        setMaxWidth(undefined)
        return
      }
      setBelow(false)
      setSideOffset(Math.max(0, box.left - left) + PANEL_GAP)
      setMaxWidth(room)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(trigger)
    observer.observe(panel)
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [open, cardWidth])

  const crossing = useRef<{ hold: () => boolean; stop: () => void } | null>(null)
  const settle = useCallback(() => {
    crossing.current?.stop()
    crossing.current = null
  }, [])
  const close = useCallback(() => {
    settle()
    setOpen(false)
  }, [settle])
  useEffect(() => settle, [settle])
  // A press on the row (its ⋯ included) closes the card, so a menu never opens beside it.
  useEffect(() => {
    const row = triggerNode.current?.parentElement
    if (!open || !row) {
      return
    }
    row.addEventListener('pointerdown', close, true)
    return () => row.removeEventListener('pointerdown', close, true)
  }, [open, close])

  const onPointerLeave = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (!open || event.pointerType === 'touch') {
        return
      }
      const row = event.currentTarget
      settle()
      // A card below that fits lets the pointer through to the next rows: nothing to cross to. One that
      // scrolls is reached across the gap within the HoverCard's own close delay.
      if (below) {
        if (!scrolls) {
          close()
        }
        return
      }
      if (overAnotherTrigger(event.relatedTarget, row)) {
        return
      }
      // A fast move can report its destination as the leave coordinate.
      const box = row.getBoundingClientRect()
      const exit = { x: box.left, y: Math.max(box.top, Math.min(box.bottom, event.clientY)) }
      let pointer: Point | null = { x: event.clientX, y: event.clientY }
      let held = false
      const hold = (): boolean => {
        const card = cardNode.current?.getBoundingClientRect()
        held = Boolean(pointer && card && inRowCardGraceArea(pointer, exit, card))
        return held
      }
      const onMove = (move: PointerEvent): void => {
        pointer = overAnotherTrigger(move.target, row) ? null : { x: move.clientX, y: move.clientY }
        if (held && !hold()) {
          close()
        }
      }
      crossing.current = { hold, stop: trackPointerInGap(onMove, close) }
    },
    [open, below, scrolls, close, settle]
  )

  const onOpenChange = useCallback(
    (next: boolean) => {
      if (next) {
        setOpen(true)
      } else if (!crossing.current?.hold()) {
        close()
      }
    },
    [close]
  )

  return {
    root: { open, onOpenChange },
    trigger: {
      ref: useCallback((node: HTMLElement | null) => {
        triggerNode.current = node
      }, []),
      // Back on the row or on the card: the HoverCard's own hover handling takes over again.
      onPointerEnter: settle,
      onPointerLeave,
      // Only focus the user moves with Tab or row navigation keys previews: focus put back by code must not,
      // or the card covers what the user reaches for next.
      onFocus: useCallback((event: React.FocusEvent<HTMLElement>) => {
        if (!isKeyboardNavigationFocus()) {
          event.preventDefault()
        }
      }, [])
    },
    content: {
      ref: useCallback((node: HTMLElement | null) => {
        cardNode.current = node
        if (!node) {
          return
        }
        // Below its row, a card that scrolls takes the pointer so its hidden content stays reachable.
        const measure = (): void => setScrolls(node.scrollHeight > node.clientHeight + 1)
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(node)
        return () => {
          observer.disconnect()
          cardNode.current = null
        }
      }, []),
      onPointerEnter: settle,
      onPointerDownOutside: settle,
      onEscapeKeyDown: settle,
      style: { maxWidth },
      'data-bot-row-card-pass-through': below && !scrolls ? '' : undefined,
      side: below ? ('bottom' as const) : ('left' as const),
      align: 'start' as const,
      sideOffset,
      collisionPadding: PANEL_GAP
    }
  }
}
