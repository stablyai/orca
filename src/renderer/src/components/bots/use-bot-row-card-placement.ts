import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { inRowCardGraceArea, type Point } from './bot-row-card-grace'
import { isKeyboardNavigationFocus, trackKeyboardNavigation } from './keyboard-navigation-focus'

/** The right sidebar's panel; a row's card opens outside its left edge. */
const SIDE_PANEL = '[data-right-sidebar-panel]'
/** Between the card's right edge and the panel's left edge. */
const PANEL_GAP = 8
/** The `row-details` card's own width (`w-64`). With less room beside the panel than the card's width,
 *  it opens below its row instead of squeezing. Callers with another card variant pass its width. */
export const ROW_CARD_WIDTH = 256
/** Between a card below (or above) its row and the row. */
const ROW_GAP = 4

type Box = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>

export type BotRowCardPlace = {
  side: 'left' | 'bottom'
  sideOffset: number
  maxWidth: number
}

/**
 * Where a row's card opens so it never covers its own row: left of the panel's edge (`edge`, the row's
 * own left outside a panel) while there's room, else below the row, which the card flips above at the
 * window's bottom. `trigger` is the card's anchor inside `row`.
 */
export function botRowCardPlace(
  trigger: Box,
  row: Box,
  edge: number,
  windowWidth: number,
  cardWidth: number = ROW_CARD_WIDTH
): BotRowCardPlace {
  const room = edge - 2 * PANEL_GAP
  if (room >= cardWidth) {
    return {
      side: 'left',
      sideOffset: Math.max(0, trigger.left - edge) + PANEL_GAP,
      maxWidth: room
    }
  }
  // The same offset clears the row both ways, so a flip above it covers nothing either.
  const clear = Math.max(0, row.bottom - trigger.bottom, trigger.top - row.top)
  return {
    side: 'bottom',
    sideOffset: clear + ROW_GAP,
    maxWidth: Math.max(0, windowWidth - 2 * PANEL_GAP)
  }
}

function overAnotherTrigger(target: EventTarget | null, row: Element | null): boolean {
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

/** `cardWidth`: the card variant's own width, for the room it needs beside the panel. */
export function useBotRowCardPlacement(cardWidth: number = ROW_CARD_WIDTH) {
  const triggerNode = useRef<HTMLElement | null>(null)
  const cardNode = useRef<HTMLElement | null>(null)
  const [cardElement, setCardElement] = useState<HTMLElement | null>(null)
  const [open, setOpen] = useState(false)
  const [place, setPlace] = useState<BotRowCardPlace | null>(null)
  const [overflows, setOverflows] = useState(false)
  useEffect(trackKeyboardNavigation, [])
  useLayoutEffect(() => {
    const trigger = triggerNode.current
    if (!open || !trigger) {
      return
    }
    const panel = trigger.closest(SIDE_PANEL)
    const row = trigger.closest('[data-bot-panel-row]') ?? trigger.parentElement ?? trigger
    const measure = (): void => {
      const rowBox = row.getBoundingClientRect()
      const edge = panel ? panel.getBoundingClientRect().left : rowBox.left
      const next = botRowCardPlace(
        trigger.getBoundingClientRect(),
        rowBox,
        edge,
        window.innerWidth,
        cardWidth
      )
      setPlace((last) =>
        last &&
        last.side === next.side &&
        last.sideOffset === next.sideOffset &&
        last.maxWidth === next.maxWidth
          ? last
          : next
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(trigger)
    if (panel) {
      observer.observe(panel)
    }
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [open, cardWidth])
  const side = place?.side ?? 'left'
  // Below or above its row, a card only passes clicks through while it fits without scrolling; an
  // overflowing card takes pointer and wheel input so its fitted inner scroll stays usable by mouse.
  useLayoutEffect(() => {
    if (!open || side === 'left' || !cardElement) {
      setOverflows(false)
      return
    }
    const measure = (): void => {
      const next = cardElement.scrollHeight > cardElement.clientHeight + 1
      setOverflows((last) => (last === next ? last : next))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(cardElement)
    if (cardElement.firstElementChild) {
      observer.observe(cardElement.firstElementChild)
    }
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [open, side, cardElement])
  const passThrough = side !== 'left' && !overflows

  const crossing = useRef<{ hold: (at?: Point) => boolean; stop: () => void } | null>(null)
  const settle = useCallback(() => {
    crossing.current?.stop()
    crossing.current = null
  }, [])
  const close = useCallback(() => {
    settle()
    setOpen(false)
  }, [settle])
  useEffect(() => settle, [settle])
  // A press anywhere on the row (its ⋯ or Pause) closes the card, so a menu never opens beside it.
  useEffect(() => {
    const row = triggerNode.current?.parentElement
    if (!open || !row) {
      return
    }
    row.addEventListener('pointerdown', close, true)
    // A card keyboard focus opened has no pointer on its row to leave: the pointer reaching another row
    // closes it, so that row's card never opens beside this one.
    // On the way to a card below (or above) its row, the pointer crosses the next row's trigger in the
    // gap: that keeps the card while the pointer stays between the row and the card.
    const onOver = (event: PointerEvent): void => {
      if (
        event.pointerType !== 'touch' &&
        overAnotherTrigger(event.target, triggerNode.current) &&
        !crossing.current?.hold({ x: event.clientX, y: event.clientY })
      ) {
        close()
      }
    }
    document.addEventListener('pointerover', onOver, true)
    return () => {
      row.removeEventListener('pointerdown', close, true)
      document.removeEventListener('pointerover', onOver, true)
    }
  }, [open, close])

  const onPointerLeave = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (!open || event.pointerType === 'touch') {
        return
      }
      const row = event.currentTarget
      settle()
      if (passThrough) {
        // A non-overflowing card over the next rows can't be crossed to; leaving the row closes it at once.
        close()
        return
      }
      // Beside the panel nothing lies between the row and its card: another row is where the pointer went.
      const vertical = side !== 'left'
      if (!vertical && overAnotherTrigger(event.relatedTarget, row)) {
        return
      }
      // A fast move can report its destination as the leave coordinate.
      const box = row.getBoundingClientRect()
      const cardBox = cardNode.current?.getBoundingClientRect()
      const exit =
        side === 'left'
          ? { x: box.left, y: Math.max(box.top, Math.min(box.bottom, event.clientY)) }
          : {
              x: Math.max(box.left, Math.min(box.right, event.clientX)),
              y: cardBox && cardBox.bottom <= box.top ? box.top : box.bottom
            }
      let pointer: Point | null = { x: event.clientX, y: event.clientY }
      let held = false
      const hold = (at?: Point): boolean => {
        if (at) {
          pointer = at
        }
        const card = cardNode.current?.getBoundingClientRect()
        held = Boolean(pointer && card && inRowCardGraceArea(pointer, exit, card))
        return held
      }
      const onMove = (move: PointerEvent): void => {
        pointer =
          !vertical && overAnotherTrigger(move.target, row)
            ? null
            : { x: move.clientX, y: move.clientY }
        if (held && !hold()) {
          close()
        }
      }
      crossing.current = { hold, stop: trackPointerInGap(onMove, close) }
    },
    [open, passThrough, side, close, settle]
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
      // Only focus the user moved with the keyboard previews; focus put back by code must not, or the
      // card covers what the user reaches for next.
      onFocus: useCallback((event: React.FocusEvent<HTMLElement>) => {
        if (!isKeyboardNavigationFocus()) {
          event.preventDefault()
        }
      }, [])
    },
    content: {
      ref: useCallback((node: HTMLElement | null) => {
        cardNode.current = node
        setCardElement(node)
      }, []),
      onPointerEnter: settle,
      onPointerDownOutside: settle,
      onEscapeKeyDown: settle,
      style: { maxWidth: place?.maxWidth },
      // Below or above, a non-overflowing card lies over the next rows: the pointer goes through it (and
      // its popper wrapper, in main.css) to them, so moving down the list reaches the next row.
      'data-bot-row-card-pass-through': passThrough ? '' : undefined,
      side,
      align: 'start' as const,
      sideOffset: place?.sideOffset ?? PANEL_GAP,
      collisionPadding: PANEL_GAP
    }
  }
}
