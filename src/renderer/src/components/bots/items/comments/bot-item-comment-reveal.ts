// Brings an Activity comment card into view: centred, so the sticky header never covers it. A quote's
// jump focuses the card; the comment box's "Replying to" only lights it, so typing stays in the box.
// A held answer lights its question card, scrolling only to bring the card's question lines into view.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { nativeChatDockFade } from '../../../native-chat/appearance/native-chat-dock-fade'
import type { NativeChatTranscriptScroll } from '../../../native-chat/viewport/scroll/native-chat-transcript-scroll-types'
import type { BotItemViewRead } from '../use-bot-item-view'
import { useScrollPaddingBelow } from '../use-bot-item-scroll-padding'
import {
  BOT_ITEM_ACTIVITY_DRAW_EVENT,
  BOT_ITEM_COMMENT_SLOT_ATTRIBUTE
} from '../activity/use-bot-item-activity-window'
import type { GroupItemOwner } from '../../groups/bot-group-items-scope'
import { BOT_TRANSCRIPT_LEAVE_END_EVENT } from '../../chats/use-bot-transcript-follow'

/** Marks a card so a jump can find it. */
export const BOT_ITEM_COMMENT_ATTRIBUTE = 'data-bot-item-comment-id'
/** A card's highlight: `on`, then `fading` as ring and tint ease out (`data-[flash=…]:` in its classes). */
const BOT_ITEM_COMMENT_FLASH_ATTRIBUTE = 'data-flash'
const FLASH_HOLD_MS = 1200
/** Matches the card's fading transition. */
const FLASH_FADE_MS = 600
/** With reduced motion the highlight holds, then goes with no fade. */
const FLASH_STILL_MS = 1600
/** An explicit reveal is the reader's move: the item's initial positioning stops. */
const BOT_ITEM_REVEALED_EVENT = 'bot-item-revealed'
const flashTimers = new WeakMap<HTMLElement, number>()

function flash(
  target: HTMLElement,
  still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
): void {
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

/** The sticky header's height, set as the scroller's padding. */
function stickyHeaderInset(scroller: HTMLElement): number {
  return Number.parseFloat(scroller.style.scrollPaddingTop) || 0
}

/** Where a question card lands below the sticky header: its end when it is taller than the room there (less the
 *  8px inset), so its question and quick replies show. */
function botItemQuestionCardEdge(card: HTMLElement, scroller: HTMLElement): 'end' | undefined {
  // Room between the sticky header and the end fade, where text is dimmed.
  const room = scroller.clientHeight - stickyHeaderInset(scroller) - nativeChatDockFade(scroller)
  return card.offsetHeight > room - 8 ? 'end' : undefined
}

/** Whether the card's question lines (or the whole card when it has none) show whole below the sticky header. */
function botItemQuestionLinesShown(card: HTMLElement, scroller: HTMLElement): boolean {
  const lines = card.querySelector('[data-bot-item-question]') ?? card
  const shown = lines.getBoundingClientRect()
  const view = scroller.getBoundingClientRect()
  const top = view.top + stickyHeaderInset(scroller)
  return shown.top >= top && shown.bottom <= view.bottom - nativeChatDockFade(scroller)
}

function questionCard(root: ParentNode | null, questionId: string | undefined): HTMLElement | null {
  return questionId === undefined
    ? null
    : (root?.querySelector<HTMLElement>(
        `[${BOT_ITEM_COMMENT_ATTRIBUTE}="${CSS.escape(questionId)}"]`
      ) ?? null)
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

/** The comment box's ways to its question card: `show` ("Replying to") centres and lights it; `held` lights it once
 *  Enter's hold has drawn, scrolling only when its question lines are out of view, to where opening the item lands it. */
export function useBotItemQuestionReveal(
  scrollRef: RefObject<HTMLDivElement | null>,
  scrollMessageToTop: NativeChatTranscriptScroll['scrollMessageToTop']
): { show: (eventId: string) => void; held: (askId: string) => void } {
  const [held, setHeld] = useState<{ askId: string } | null>(null)
  const scrollTo = useLatestHandler(scrollMessageToTop)
  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (!held || !scroller) {
      return
    }
    // Always drawn: the Activity keeps the answered ask's row.
    const card = scroller.querySelector<HTMLElement>(
      `[${BOT_ITEM_COMMENT_ATTRIBUTE}="${CSS.escape(held.askId)}"]`
    )
    if (!card) {
      return
    }
    if (!botItemQuestionLinesShown(card, scroller)) {
      scrollTo(card, botItemQuestionCardEdge(card, scroller), 8)
    }
    flash(card)
  }, [held, scrollRef, scrollTo])
  return useMemo(
    () => ({
      show: (eventId: string) => revealBotItemComment(scrollRef.current, eventId, 'flash'),
      held: (askId: string) => setHeld({ askId })
    }),
    [scrollRef]
  )
}

/** A link to the item the right sidebar already shows: back to its top, its header lit as a jumped-to
 *  comment is. Not the inbox popover's item; the header sits first in the item's scroller. */
export function ownerForOpenedItem(
  current: GroupItemOwner | null,
  openUid: string | null,
  uid: string,
  botId?: string,
  hostId?: string
): GroupItemOwner | null {
  if (openUid === uid) {
    revealOpenBotItem()
  }
  // A link naming no owner keeps the open item's: dropping it would remount the pane.
  return botId ? { uid, botId, hostId } : current?.uid === uid ? current : null
}

export function revealOpenBotItem(): void {
  const header = document.querySelector<HTMLElement>(
    '[data-right-sidebar-panel] [data-bot-item-header]'
  )
  if (!header) {
    return
  }
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const scroller = header.parentElement
  scroller?.dispatchEvent(new Event(BOT_ITEM_REVEALED_EVENT))
  // Else the next activity scrolls back down, even from the top of an item that does not yet overflow.
  scroller?.dispatchEvent(new Event(BOT_TRANSCRIPT_LEAVE_END_EVENT))
  scroller?.scrollTo({ top: 0, behavior: still ? 'auto' : 'smooth' })
  flash(header, still)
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
  scrollMessageToTop: NativeChatTranscriptScroll['scrollMessageToTop']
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
  // Where a scroll while the question shows alone left its card, below the header. Null at the end, with
  // the card below the pane, and with the fields above the Activity in view: nothing to keep in place.
  const leftAt = useRef<number | null>(null)
  const noteScroll = useLatestHandler((scroller: HTMLElement): void => {
    const card = settled.current ? null : questionCard(scroller, questionId)
    const view = scroller.getBoundingClientRect()
    const edge = view.top + stickyHeaderInset(scroller)
    const top = card?.getBoundingClientRect().top ?? view.bottom
    const isAtEnd = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 1
    const section = card?.closest('section')?.getBoundingClientRect()
    leftAt.current =
      section && section.top < edge && top < view.bottom && !isAtEnd ? top - edge : null
  })
  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) {
      return
    }
    const scrolled = (): void => noteScroll(scroller)
    scroller.addEventListener('scroll', scrolled, { passive: true })
    const moved = (): void => {
      readerMoved.current = true
    }
    // Presses and typing count anywhere in the item's pane, comment box included; scrolling only in the scroller.
    const pane = scroller.closest<HTMLElement>('[data-bot-item-focus-home]') ?? scroller
    scroller.addEventListener('wheel', moved, { passive: true })
    scroller.addEventListener('touchstart', moved, { passive: true })
    scroller.addEventListener(BOT_ITEM_REVEALED_EVENT, moved)
    pane.addEventListener('pointerdown', moved)
    pane.addEventListener('keydown', moved)
    return () => {
      scroller.removeEventListener('scroll', scrolled)
      scroller.removeEventListener('wheel', moved)
      scroller.removeEventListener('touchstart', moved)
      scroller.removeEventListener(BOT_ITEM_REVEALED_EVENT, moved)
      pane.removeEventListener('pointerdown', moved)
      pane.removeEventListener('keydown', moved)
    }
  }, [scrollRef, noteScroll])
  useLayoutEffect(() => {
    const done = settled.current
    if (done?.final || !eventsRead || !activityMounted) {
      return
    }
    if (readerMoved.current) {
      const card = questionCard(scrollRef.current, questionId)
      if (card && leftAt.current !== null) {
        scrollMessageToTop(card, undefined, leftAt.current)
      }
      settled.current = { questionId, final: true }
      return
    }
    if (done && done.questionId === questionId) {
      settled.current = { questionId, final: refreshed }
      return
    }
    if (!questionId) {
      // An older read with no question may predate a new one; only the fresh read settles it.
      if (refreshed) {
        settled.current = { questionId, final: true }
      }
      return
    }
    const target = questionCard(scrollRef.current, questionId)
    if (!target) {
      if (!hasEarlier && refreshed) {
        settled.current = { questionId, final: true }
      }
      return
    }
    settled.current = { questionId, final: refreshed }
    const scroller = scrollRef.current
    scrollMessageToTop(target, scroller ? botItemQuestionCardEdge(target, scroller) : undefined, 8)
  }, [
    questionId,
    eventsRead,
    refreshed,
    activityMounted,
    events.length,
    hasEarlier,
    scrollRef,
    scrollMessageToTop
  ])
  return headerRef
}
