// Brings an Activity comment card into view: centred, so the sticky header never covers it. A quote's
// jump focuses the card; the comment box's "Replying to" only lights it, so typing stays in the box.
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import {
  motionSafeScrollBehavior,
  readPrefersReducedMotion
} from '@/hooks/theme/usePrefersReducedMotion'
import type { BotItemViewRead } from './use-bot-item-view'
import { useScrollPaddingBelow } from './use-bot-item-scroll-padding'
import {
  BOT_ITEM_ACTIVITY_DRAW_EVENT,
  BOT_ITEM_COMMENT_SLOT_ATTRIBUTE
} from './use-bot-item-activity-window'

/** Marks a card so a jump can find it. */
export const BOT_ITEM_COMMENT_ATTRIBUTE = 'data-bot-item-comment-id'
/** A card's highlight: `on`, then `fading` as ring and tint ease out (`data-[flash=…]:` in its classes). */
const BOT_ITEM_COMMENT_FLASH_ATTRIBUTE = 'data-flash'
const FLASH_HOLD_MS = 1200
/** Matches the card's fading transition. */
const FLASH_FADE_MS = 600
/** With reduced motion the highlight holds, then goes with no fade. */
const FLASH_STILL_MS = 1600
const flashTimers = new WeakMap<HTMLElement, number>()

const PROMPT = '[data-bot-item-prompt]'
const LAST_COMMENT = `[${BOT_ITEM_COMMENT_SLOT_ATTRIBUTE}]:last-child`

function roomBelowHeader(scroller: HTMLElement): number {
  return scroller.clientHeight - (Number.parseFloat(scroller.style.scrollPaddingTop) || 0)
}

// A step can grow above and below the focused answer. Keep the question and Send visible together when possible.
export function revealBotItemStep(node: HTMLElement): void {
  const scroller = node.closest<HTMLElement>('[data-bot-item-activity-scroll]')
  const question = node.closest<HTMLElement>('[data-bot-item-question="waiting"]')
  if (scroller && question && question.offsetHeight + 16 <= roomBelowHeader(scroller)) {
    question.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  } else {
    node.closest<HTMLElement>(PROMPT)?.scrollIntoView({ block: 'start', inline: 'nearest' })
    node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
}

function flash(target: HTMLElement, still: boolean): void {
  const later = (ms: number, run: () => void): void => {
    window.clearTimeout(flashTimers.get(target))
    flashTimers.set(target, window.setTimeout(run, ms))
  }
  const end = (): void => {
    target.removeAttribute(BOT_ITEM_COMMENT_FLASH_ATTRIBUTE)
    flashTimers.delete(target)
  }
  target.setAttribute(BOT_ITEM_COMMENT_FLASH_ATTRIBUTE, 'on')
  if (still) {
    later(FLASH_STILL_MS, end)
    return
  }
  later(FLASH_HOLD_MS, () => {
    target.setAttribute(BOT_ITEM_COMMENT_FLASH_ATTRIBUTE, 'fading')
    later(FLASH_FADE_MS, end)
  })
}

export function revealBotItemComment(
  root: ParentNode | null | undefined,
  eventId: string,
  mark: 'focus' | 'flash'
): void {
  const card = (): HTMLElement | null =>
    root?.querySelector<HTMLElement>(`[${BOT_ITEM_COMMENT_ATTRIBUTE}="${CSS.escape(eventId)}"]`) ??
    null
  const drawn = card()
  // Scrolled out of the Activity's drawn rows: its slot draws it first.
  const target =
    drawn ??
    (root
      ?.querySelector(`[${BOT_ITEM_COMMENT_SLOT_ATTRIBUTE}="${CSS.escape(eventId)}"]`)
      ?.dispatchEvent(new CustomEvent(BOT_ITEM_ACTIVITY_DRAW_EVENT, { bubbles: true }))
      ? card()
      : null)
  if (!target) {
    return
  }
  // The active prompt can sit hundreds of lines below the start of the comment.
  const prompt = target.querySelector<HTMLElement>(PROMPT)
  const anchor = prompt ?? target
  const block = prompt ? 'start' : 'center'
  if (drawn) {
    anchor.scrollIntoView({ block, behavior: motionSafeScrollBehavior() })
  } else {
    // Rows drawn around it take their real heights over the next frames: centred again after each.
    const centre = (frames: number): void => {
      if (anchor.isConnected) {
        anchor.scrollIntoView({ block })
      }
      if (frames > 0) {
        requestAnimationFrame(() => centre(frames - 1))
      }
    }
    centre(3)
  }
  if (mark === 'focus') {
    target.focus({ preventScroll: true })
    return
  }
  flash(target, readPrefersReducedMotion())
}

function isEarlierRetryInput(pane: HTMLElement, event: Event): boolean {
  const retry = pane.querySelector('[data-bot-item-earlier-retry]')
  const { target } = event
  if (!retry || !(target instanceof Node)) {
    return false
  }
  if (event instanceof KeyboardEvent) {
    // Tabbing to Retry from the pane can pass through Home first.
    if (event.key === 'Tab' && !event.shiftKey) {
      return Boolean(target.compareDocumentPosition(retry) & Node.DOCUMENT_POSITION_FOLLOWING)
    }
    return retry.contains(target) && (event.key === 'Enter' || event.key === ' ')
  }
  return event instanceof PointerEvent && event.button === 0 && retry.contains(target)
}

/** Loads earlier pages if needed and scrolls the active Needs you question card below the sticky header on open,
 *  or, when the card is taller than the room there, brings its end (the question and quick replies) into view.
 *  A reopened item paints from its last read first; if the fresh read names another question, it scrolls there once more.
 *  Returns the sticky header's ref: its height is the scroller's padding, set before this scroll reads it. */
export function useScrollToInitialBotItemQuestion(
  scrollRef: RefObject<HTMLDivElement | null>,
  questionId: string | undefined,
  view: BotItemViewRead,
  activityMounted: boolean,
  scrollMessageToTop: (element: HTMLElement, edge?: 'start' | 'end', inset?: number) => void,
  jumpToLatest: () => void
): RefObject<HTMLDivElement | null> {
  const { events, eventsRead, refreshed, hasEarlier, loadEarlier } = view
  // Declared first: layout effects run in order, and the scroll below reads this padding.
  const headerRef = useScrollPaddingBelow(scrollRef, view.item)
  const earliest = events[0]?.id
  const questionUnread =
    eventsRead && questionId !== undefined && !events.some((event) => event.id === questionId)
  useEffect(() => {
    if (questionUnread && hasEarlier) {
      loadEarlier()
    }
  }, [questionUnread, hasEarlier, earliest, loadEarlier])

  // The question scrolled to; `final` once the fresh read has confirmed it (or that there is none).
  const settled = useRef<{ questionId: string | undefined; final: boolean } | null>(null)
  // Set once the reader scrolls, presses or types in the item; a fresh read then never moves them.
  const readerMoved = useRef(false)
  const pendingFit = useRef<ResizeObserver | null>(null)
  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) {
      return
    }
    // Presses and typing count anywhere in the item's pane, comment box included; scrolling only in the scroller.
    const pane =
      scroller.closest<HTMLElement>('[data-bot-item-pane]') ??
      scroller.closest<HTMLElement>('[data-bot-item-focus-home]') ??
      scroller
    const moved = (event: Event): void => {
      if (readerMoved.current || (questionUnread && isEarlierRetryInput(pane, event))) {
        return
      }
      readerMoved.current = true
      pendingFit.current?.disconnect()
      pendingFit.current = null
    }
    scroller.addEventListener('wheel', moved, { passive: true })
    scroller.addEventListener('touchstart', moved, { passive: true })
    pane.addEventListener('pointerdown', moved)
    pane.addEventListener('keydown', moved)
    return () => {
      scroller.removeEventListener('wheel', moved)
      scroller.removeEventListener('touchstart', moved)
      pane.removeEventListener('pointerdown', moved)
      pane.removeEventListener('keydown', moved)
    }
  }, [scrollRef, questionUnread])
  useLayoutEffect(() => {
    const done = settled.current
    // Resume only the unfinished fit when a refresh restarts this effect.
    const refitting = pendingFit.current !== null && done?.questionId === questionId
    if ((done?.final && !refitting) || !eventsRead || !activityMounted) {
      return
    }
    if (readerMoved.current) {
      settled.current = { questionId, final: true }
      return
    }
    if (done && done.questionId === questionId && !refitting) {
      settled.current = { questionId, final: refreshed }
      return
    }
    pendingFit.current = null
    if (!questionId) {
      // An older read with no question may predate a new one; only the fresh read settles it.
      if (refreshed) {
        settled.current = { questionId, final: true }
      }
      return
    }
    const target = scrollRef.current?.querySelector<HTMLElement>(
      `[${BOT_ITEM_COMMENT_ATTRIBUTE}="${CSS.escape(questionId)}"]`
    )
    if (!target) {
      if (!hasEarlier && refreshed) {
        settled.current = { questionId, final: true }
      }
      return
    }
    settled.current = { questionId, final: refreshed }
    const scroller = scrollRef.current
    if (!scroller) {
      return
    }
    const prompt = target.querySelector<HTMLElement>(PROMPT)
    const align = (): boolean => {
      const room = roomBelowHeader(scroller)
      const latest = target.closest(LAST_COMMENT)
      if (prompt) {
        // Measure scroll offsets in layout pixels even during the Activity popover's zoom.
        const rect = scroller.getBoundingClientRect()
        const scale = rect.height / scroller.offsetHeight || 1
        const top = prompt.getBoundingClientRect().top
        if ((target.getBoundingClientRect().bottom - top) / scale + 8 > room) {
          scrollMessageToTop(prompt, 'start', 8)
          return Boolean(latest)
        }
        if (
          latest &&
          scroller.scrollHeight - scroller.scrollTop - (top - rect.top) / scale + 8 > room
        ) {
          scrollMessageToTop(target, 'end')
          return true
        }
      }
      if (latest) {
        // Aligning a row detaches transcript follow, stranding Send when the composer grows.
        jumpToLatest()
      } else {
        scrollMessageToTop(target, target.offsetHeight > room - 8 ? 'end' : undefined, 8)
      }
      return false
    }
    if (!align() || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(() => {
      if (!target.isConnected || !target.closest(LAST_COMMENT) || readerMoved.current || !align()) {
        observer.disconnect()
        pendingFit.current = null
      }
    })
    pendingFit.current = observer
    observer.observe(scroller)
    observer.observe(target)
    return () => observer.disconnect()
  }, [
    questionId,
    eventsRead,
    refreshed,
    activityMounted,
    events.length,
    hasEarlier,
    scrollRef,
    scrollMessageToTop,
    jumpToLatest
  ])
  return headerRef
}
