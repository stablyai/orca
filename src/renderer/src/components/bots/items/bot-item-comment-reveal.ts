// Brings an Activity comment card into view: centred, so the sticky header never covers it. A quote's
// jump focuses the card; the comment box's "Replying to" only lights it, so typing stays in the box.
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { botItemActivity, botItemWaitEntryKey } from '../../../../../shared/bots/bot-item-activity'
import {
  normalizeBotItemInitialScrollPosition,
  resolveBotItemInitialScrollTarget,
  type BotItemInitialScrollPosition
} from '../../../../../shared/bots/bot-item-scroll-position'
import type { BotItemViewRead } from './use-bot-item-view'
import { useScrollPaddingBelow } from './use-bot-item-scroll-padding'
import {
  BOT_ITEM_ACTIVITY_DRAW_EVENT,
  BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE,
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
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (drawn) {
    target.scrollIntoView({ block: 'center', behavior: still ? 'auto' : 'smooth' })
  } else {
    // Rows drawn around it take their real heights over the next frames: centred again after each.
    const centre = (frames: number): void => {
      if (target.isConnected) {
        target.scrollIntoView({ block: 'center' })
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
  flash(target, still)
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
  scrollToTop?: () => void,
  jumpToLatest?: () => void,
  initialScrollPositionOverride?: BotItemInitialScrollPosition
): RefObject<HTMLDivElement | null> {
  const storedScrollPosition = useAppStoreKey(
    'settings',
    (settings) => settings?.botItemInitialScrollPosition
  )
  const initialScrollPosition =
    initialScrollPositionOverride ?? normalizeBotItemInitialScrollPosition(storedScrollPosition)
  const { events, eventsRead, refreshed, hasEarlier, loadEarlier } = view
  // Declared first: layout effects run in order, and the scroll below reads this padding.
  const headerRef = useScrollPaddingBelow(scrollRef, view.item)
  const earliest = events[0]?.id
  const questionUnread =
    initialScrollPosition === 'bottom' &&
    eventsRead &&
    questionId !== undefined &&
    !events.some((event) => event.id === questionId)
  useEffect(() => {
    if (questionUnread && hasEarlier) {
      loadEarlier()
    }
  }, [questionUnread, hasEarlier, earliest, loadEarlier])

  // The target scrolled to; `final` once the fresh read has confirmed it (or that there is none).
  const settled = useRef<{ targetKey: string | undefined; final: boolean } | null>(null)
  // Set once the reader scrolls, presses or types in the item; a fresh read then never moves them.
  const readerMoved = useRef(false)
  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) {
      return
    }
    const moved = (): void => {
      readerMoved.current = true
    }
    // Presses and typing count anywhere in the item's pane, comment box included; scrolling only in the scroller.
    const pane = scroller.closest<HTMLElement>('[data-bot-item-focus-home]') ?? scroller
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
  }, [scrollRef])
  useLayoutEffect(() => {
    const done = settled.current
    if (done?.final || !eventsRead || !activityMounted) {
      return
    }
    if (initialScrollPosition === 'last-reply') {
      const item = view.item
      if (!item) {
        return
      }
      const entries = botItemActivity(item, events)
      const waitKey = botItemWaitEntryKey(item, entries)
      const shown = entries.filter((entry) => entry.kind === 'comment' || entry.key !== waitKey)
      const initialTarget = resolveBotItemInitialScrollTarget(shown, 'last-reply')
      const targetKey =
        initialTarget.kind === 'entry' ? `entry:${initialTarget.entryKey}` : initialTarget.kind
      if (readerMoved.current) {
        settled.current = { targetKey, final: true }
        return
      }
      if (done && done.targetKey === targetKey) {
        settled.current = { targetKey, final: refreshed }
        return
      }
      if (initialTarget.kind === 'bottom') {
        if (done) {
          settled.current = { targetKey, final: refreshed }
          jumpToLatest?.()
        } else if (refreshed) {
          settled.current = { targetKey, final: true }
        }
        return
      }
      if (initialTarget.kind === 'top') {
        settled.current = { targetKey, final: refreshed }
        scrollToTop?.()
        return
      }
      const slot = scrollRef.current?.querySelector<HTMLElement>(
        `[${BOT_ITEM_ACTIVITY_SLOT_ATTRIBUTE}="${CSS.escape(initialTarget.entryKey)}"]`
      )
      if (!slot) {
        if (refreshed) {
          settled.current = { targetKey, final: true }
        }
        return
      }
      settled.current = { targetKey, final: refreshed }
      scrollMessageToTop(slot, 'start', 8)
      return
    }
    if (readerMoved.current) {
      settled.current = { targetKey: questionId, final: true }
      return
    }
    if (done && done.targetKey === questionId) {
      settled.current = { targetKey: questionId, final: refreshed }
      return
    }
    if (!questionId) {
      // An older read with no question may predate a new one; only the fresh read settles it.
      if (refreshed) {
        settled.current = { targetKey: questionId, final: true }
      }
      return
    }
    const target = scrollRef.current?.querySelector<HTMLElement>(
      `[${BOT_ITEM_COMMENT_ATTRIBUTE}="${CSS.escape(questionId)}"]`
    )
    if (!target) {
      if (!hasEarlier && refreshed) {
        settled.current = { targetKey: questionId, final: true }
      }
      return
    }
    settled.current = { targetKey: questionId, final: refreshed }
    // Why: a card taller than the room below the header (less the 8px inset) would hide its question and quick
    // replies; show its end.
    const scroller = scrollRef.current
    const room = scroller
      ? scroller.clientHeight - (Number.parseFloat(scroller.style.scrollPaddingTop) || 0)
      : Number.POSITIVE_INFINITY
    scrollMessageToTop(target, target.offsetHeight > room - 8 ? 'end' : undefined, 8)
  }, [
    initialScrollPosition,
    questionId,
    view.item,
    events,
    eventsRead,
    refreshed,
    activityMounted,
    events.length,
    hasEarlier,
    scrollRef,
    scrollMessageToTop,
    scrollToTop,
    jumpToLatest
  ])
  return headerRef
}
