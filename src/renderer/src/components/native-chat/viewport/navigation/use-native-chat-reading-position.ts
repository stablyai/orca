import { useCallback, useContext, useEffect, useLayoutEffect, useRef } from 'react'
import type { HistoryJumpResult } from './use-native-chat-history-jump'
import { nativeChatRowDrawnAbove } from '../virtualization/use-native-chat-viewport-align'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  NativeChatViewTabContext,
  readNativeChatViewMemory,
  writeNativeChatViewMemory
} from '../../pane/ownership/native-chat-view-memory'

// Why: a chat view released while hidden comes back where its reader left off, not at the end.
// A newer read generation can supersede the first page while the chat's read owner reactivates.
const MAX_RESTORE_ATTEMPTS = 5
const READING_POSITION_SCROLL_IDLE_MS = 120
/**
 * Older pages (200 rows each) a return reads to reach its bookmark; one deeper opens at the end, so a switch never
 * replays a long chat's history.
 */
export const NATIVE_CHAT_RESTORE_MAX_PAGES = 3

export type NativeChatReadingPosition = { messageId: string; offset: number }

/**
 * The first row reaching below the viewport's top, by its message, and how far the reader is into it: a transcript
 * row, or a waiting message drawn after them. A reader past every row is held by the last one, further in.
 */
function readingPositionOf(
  container: HTMLElement,
  messageIdAt: (index: number) => string | null,
  waitingMessageIdAt: (index: number) => string | null
): NativeChatReadingPosition | null {
  const top = container.getBoundingClientRect().top
  let anchor: HTMLElement | null = null
  // Only the transcript's own rows: tool runs index their members with `data-index` too.
  for (const row of container.querySelectorAll<HTMLElement>(
    '[data-native-chat-window] > [data-index], [data-native-chat-waiting-index]'
  )) {
    anchor = row
    if (row.getBoundingClientRect().bottom > top) {
      break
    }
  }
  if (!anchor) {
    return null
  }
  const { index, nativeChatWaitingIndex } = anchor.dataset
  const messageId =
    index === undefined
      ? waitingMessageIdAt(Number.parseInt(nativeChatWaitingIndex ?? '', 10))
      : messageIdAt(Number.parseInt(index, 10))
  // Measured from where the row draws, as a landing aligns it: a continuing row draws above its own top.
  const drawnTop = anchor.getBoundingClientRect().top - nativeChatRowDrawnAbove(anchor)
  return messageId ? { messageId, offset: Math.max(0, top - drawnTop) } : null
}

/** Remembers the reading position when a reader away from the end leaves; a later fresh mount jumps back to it. */
export function useNativeChatReadingPosition({
  positionKey,
  isVisible,
  ready,
  scrollRef,
  readerAtEnd,
  messageIdAt,
  waitingMessageIdAt,
  jumpTo,
  onGiveUp
}: {
  /** One per transcript: a session's main list and each subagent's list read separately. */
  positionKey: string
  isVisible: boolean
  ready: boolean
  scrollRef: React.RefObject<HTMLDivElement | null>
  readerAtEnd: () => boolean
  /** The message a transcript row shows, for rows of any kind. */
  messageIdAt: (index: number) => string | null
  /** The message a waiting row shows. */
  waitingMessageIdAt: (index: number) => string | null
  jumpTo: (
    position: NativeChatReadingPosition,
    settled: (result: HistoryJumpResult) => void,
    /** Older pages left to this return, across its retries. */
    budget: { pages: number }
  ) => void
  /** History never became readable this reveal (every try superseded): the view opens as it would unbookmarked. */
  onGiveUp: () => void
}): () => boolean {
  const tab = useContext(NativeChatViewTabContext)
  const key = `reading-position:${positionKey}`
  // A reveal of a view that stayed mounted already holds its offset; only a fresh mount, or one whose restore
  // failed to load history, restores.
  const freshMountRef = useRef(true)
  // The restore in flight; an effect replay (StrictMode, a hide mid-restore) keeps the bookmark and retries it.
  const restoringRef = useRef<NativeChatReadingPosition | null>(null)
  // A restore that never read history: its bookmark waits for a later remount unless the reader moves on.
  const gaveUpRef = useRef(false)
  const latest = useRef({ readerAtEnd, jumpTo, messageIdAt, waitingMessageIdAt, onGiveUp })
  // Cached detached position from scroll events, used if a slot swap replaces DOM rows before cleanup runs.
  const cachedDetachedRef = useRef<{
    tabId: string
    key: string
    position: NativeChatReadingPosition | null
  } | null>(null)
  const lastTabIdRef = useRef<string | undefined>(tab?.tabId)
  useLayoutEffect(() => {
    latest.current = { readerAtEnd, jumpTo, messageIdAt, waitingMessageIdAt, onGiveUp }
  })
  // Swapping a persistent slot to another chat tab starts a fresh restore; switching transcripts within the same tab keeps freshMountRef.
  useLayoutEffect(() => {
    if (lastTabIdRef.current !== tab?.tabId) {
      lastTabIdRef.current = tab?.tabId
      freshMountRef.current = true
      gaveUpRef.current = false
      restoringRef.current = null
    }
  }, [tab?.tabId])
  // A given-up restore belongs to its own transcript; another one's bookmark is handled as usual.
  useLayoutEffect(() => {
    gaveUpRef.current = false
  }, [key])
  // Track detached scroll position on scroll idle so scrolling avoids per-frame DOM layout walks while a slot swap still has the outgoing chat's position.
  useEffect(() => {
    const container = scrollRef.current
    if (!isVisible || !ready || !tab || !container) {
      return
    }
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    const capture = (): void => {
      idleTimer = null
      const position = !latest.current.readerAtEnd()
        ? readingPositionOf(
            container,
            latest.current.messageIdAt,
            latest.current.waitingMessageIdAt
          )
        : null
      cachedDetachedRef.current = { tabId: tab.tabId, key, position }
    }
    const onScroll = (): void => {
      // Clear stale cache while scrolling so an immediate tab switch falls back to live measurement.
      cachedDetachedRef.current = null
      if (idleTimer !== null) {
        clearTimeout(idleTimer)
      }
      idleTimer = setTimeout(capture, READING_POSITION_SCROLL_IDLE_MS)
    }
    container.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      container.removeEventListener('scroll', onScroll)
      if (idleTimer !== null) {
        clearTimeout(idleTimer)
      }
    }
  }, [isVisible, ready, tab, key, scrollRef])
  // Leaving reads the rows while they are still laid out, before a hide takes them off the page.
  useLayoutEffect(() => {
    const container = scrollRef.current
    if (!isVisible || !ready || !tab) {
      return
    }
    return () => {
      if (restoringRef.current !== null) {
        restoringRef.current = null
        return
      }
      const cached = cachedDetachedRef.current
      const next =
        cached && cached.tabId === tab.tabId && cached.key === key
          ? cached.position
          : container && !latest.current.readerAtEnd()
            ? readingPositionOf(
                container,
                latest.current.messageIdAt,
                latest.current.waitingMessageIdAt
              )
            : null
      if (next === null && (freshMountRef.current || gaveUpRef.current)) {
        return
      }
      freshMountRef.current = false
      gaveUpRef.current = false
      writeNativeChatViewMemory(tab, key, next ?? undefined, KEPT_TRANSCRIPTS_PER_TAB)
    }
  }, [isVisible, ready, tab, key, scrollRef])
  // Start the restore after visibility cleanup has canceled the previous history jump.
  useEffect(() => {
    if (!isVisible || !ready || !tab) {
      return
    }
    let cancelled = false
    let frame = 0
    const position = freshMountRef.current
      ? readNativeChatViewMemory<NativeChatReadingPosition>(tab, key)
      : undefined
    if (position === undefined) {
      freshMountRef.current = false
      if (!gaveUpRef.current) {
        writeNativeChatViewMemory(tab, key, undefined)
      }
    } else {
      restoringRef.current = position
      const budget = { pages: NATIVE_CHAT_RESTORE_MAX_PAGES }
      const attempt = (tries: number): void => {
        latest.current.jumpTo(
          position,
          (result) => {
            if (cancelled) {
              return
            }
            if (result === 'superseded' && tries < MAX_RESTORE_ATTEMPTS) {
              frame = requestAnimationFrame(() => attempt(tries + 1))
              return
            }
            restoringRef.current = null
            if (result === 'failed' || result === 'superseded') {
              // History didn't load; the bookmark stays for the next reveal.
              if (result === 'superseded') {
                // Kept for a later remount; this view is past restoring, so a reveal won't pull the reader back.
                freshMountRef.current = false
                gaveUpRef.current = true
                latest.current.onGiveUp()
              }
              return
            }
            // Landed, gone, or the reader moved on: the bookmark has done its job.
            freshMountRef.current = false
            if (readNativeChatViewMemory(tab, key) === position) {
              writeNativeChatViewMemory(tab, key, undefined)
            }
          },
          budget
        )
      }
      attempt(1)
    }
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
    }
  }, [isVisible, ready, tab, key])
  return useCallback(() => restoringRef.current !== null, [])
}
