import { useCallback, useContext, useEffect, useLayoutEffect, useRef } from 'react'
import type { HistoryJumpResult, NativeChatHistoryJumpBudget } from './use-native-chat-history-jump'
import { nativeChatRowDrawnAbove } from '../virtualization/use-native-chat-viewport-align'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  NativeChatViewTabContext,
  nativeChatViewLifeOf,
  readNativeChatViewMemory,
  writeNativeChatViewMemory,
  type NativeChatViewTab
} from '../../pane/ownership/native-chat-view-memory'

// Why: a chat view released while hidden comes back where its reader left off, not at the end.
// A newer read generation can supersede the first page while the chat's read owner reactivates.
const MAX_RESTORE_ATTEMPTS = 5
/**
 * Older pages (200 rows each) a bookmark's restores may be charged to reach it; one deeper opens at the end and keeps
 * the bookmark, so a switch never replays a long chat's history.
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

/**
 * The kept bookmark: `epoch` names it, `pages` counts the older pages its restores were charged, and `deferred`
 * marks one a restore left unreached, which waits for a later mount instead of being dropped.
 */
type ReadingPositionEntry = NativeChatReadingPosition & {
  epoch: number
  pages: number
  deferred: boolean
}

/** The one bookmark a restore read, in the lifetime of its tab it read it in. */
type ReadingPositionOwner = {
  tab: NativeChatViewTab
  life: Map<string, unknown> | null
  key: string
  epoch: number
}

let lastEpoch = 0

function readEntry(tab: NativeChatViewTab, key: string): ReadingPositionEntry | undefined {
  return readNativeChatViewMemory<ReadingPositionEntry>(tab, key)
}

/** Changes the owner's bookmark only while it is still the kept one; a replaced, cleared or pruned one stays gone. */
function updateEntry(
  owner: ReadingPositionOwner,
  change: (entry: ReadingPositionEntry) => ReadingPositionEntry | undefined
): boolean {
  const entry = readEntry(owner.tab, owner.key)
  if (entry?.epoch !== owner.epoch) {
    return false
  }
  const next = change(entry)
  writeNativeChatViewMemory(owner.tab, owner.key, next, KEPT_TRANSCRIPTS_PER_TAB, owner.life)
  return readEntry(owner.tab, owner.key) === next
}

/** Charged before each page is read; a page that read nothing usable is refunded, so a retry gets it back. */
function restoreBudget(owner: ReadingPositionOwner): NativeChatHistoryJumpBudget {
  return {
    charge: () => {
      const entry = readEntry(owner.tab, owner.key)
      return (
        entry?.epoch === owner.epoch &&
        entry.pages < NATIVE_CHAT_RESTORE_MAX_PAGES &&
        updateEntry(owner, (kept) => ({ ...kept, pages: kept.pages + 1 }))
      )
    },
    refund: () => {
      updateEntry(owner, (kept) => (kept.pages > 0 ? { ...kept, pages: kept.pages - 1 } : kept))
    }
  }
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
    /** Older pages this bookmark may still be charged, across retries and remounts. */
    budget: NativeChatHistoryJumpBudget,
    /** Its pages are spent: only a row that is already loaded can be landed on. */
    spent: boolean
  ) => void
  /** History never became readable this reveal (every try superseded): the view opens as it would unbookmarked. */
  onGiveUp: () => void
}): { restoring: () => boolean; noteReaderGesture: () => void } {
  const tab = useContext(NativeChatViewTabContext)
  const key = `reading-position:${positionKey}`
  // A reveal of a view that stayed mounted already holds its offset; only a fresh mount, or one whose restore
  // failed to load history, restores.
  const freshMountRef = useRef(true)
  // The restore in flight; an effect replay (StrictMode, a hide mid-restore) keeps the bookmark and retries it.
  const restoringRef = useRef<ReadingPositionEntry | null>(null)
  // A restore that never read history: its bookmark waits for a later remount unless the reader moves on.
  const gaveUpRef = useRef(false)
  // The reader scrolled since this chat showed or its restore landed: only then may they leave an unreached bookmark.
  const gestureRef = useRef(false)
  const latest = useRef({ readerAtEnd, jumpTo, messageIdAt, waitingMessageIdAt, onGiveUp })
  // The chat and transcript now committed: a restore settling for another leaves this one's refs alone.
  const shownRef = useRef({ tabId: tab?.tabId, key })
  // Cached detached position from scroll events, used if a slot swap replaces DOM rows before cleanup runs.
  const cachedDetachedRef = useRef<{
    tabId: string
    key: string
    position: NativeChatReadingPosition | null
  } | null>(null)
  const lastTabIdRef = useRef<string | undefined>(tab?.tabId)
  useLayoutEffect(() => {
    latest.current = { readerAtEnd, jumpTo, messageIdAt, waitingMessageIdAt, onGiveUp }
    shownRef.current = { tabId: tab?.tabId, key }
  })
  // Swapping a persistent slot to another chat tab starts a fresh restore; switching transcripts within the same tab keeps freshMountRef.
  useLayoutEffect(() => {
    if (lastTabIdRef.current !== tab?.tabId) {
      lastTabIdRef.current = tab?.tabId
      freshMountRef.current = true
      gaveUpRef.current = false
      restoringRef.current = null
      gestureRef.current = false
      cachedDetachedRef.current = null
    }
  }, [tab?.tabId])
  // A given-up restore belongs to its own transcript; another one's bookmark is handled as usual.
  useLayoutEffect(() => {
    gaveUpRef.current = false
    gestureRef.current = false
    cachedDetachedRef.current = null
  }, [key])
  // Track detached scroll position passively so a slot swap still has the outgoing chat's position after commit.
  useEffect(() => {
    const container = scrollRef.current
    if (!isVisible || !ready || !tab || !container) {
      return
    }
    let frame = 0
    const capture = (): void => {
      frame = 0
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
      if (frame === 0) {
        frame = requestAnimationFrame(capture)
      }
    }
    container.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      container.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(frame)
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
      const kept = readEntry(tab, key)
      // Why: programmatic scrolls (a landing, new rows) move the view too; only the reader's own replace this bookmark.
      if (kept?.deferred && !gestureRef.current) {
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
      if (next === null && (freshMountRef.current || gaveUpRef.current || kept?.deferred)) {
        return
      }
      freshMountRef.current = false
      gaveUpRef.current = false
      cachedDetachedRef.current = null
      lastEpoch += 1
      writeNativeChatViewMemory(
        tab,
        key,
        next === null ? undefined : { ...next, epoch: lastEpoch, pages: 0, deferred: false },
        KEPT_TRANSCRIPTS_PER_TAB
      )
    }
  }, [isVisible, ready, tab, key, scrollRef])
  // Why passive: a reveal's passive cleanups (the history jump aborts on a visibility change) run first.
  useEffect(() => {
    if (!isVisible || !ready || !tab) {
      return
    }
    let cancelled = false
    let frame = 0
    const stored = freshMountRef.current ? readEntry(tab, key) : undefined
    if (stored === undefined) {
      freshMountRef.current = false
      // A mounted view keeps its own offset; an unreached bookmark still waits for a later mount.
      if (!gaveUpRef.current && readEntry(tab, key)?.deferred !== true) {
        writeNativeChatViewMemory(tab, key, undefined)
      }
    } else {
      restoringRef.current = stored
      const owner = { tab, life: nativeChatViewLifeOf(tab), key, epoch: stored.epoch }
      const spent = stored.pages >= NATIVE_CHAT_RESTORE_MAX_PAGES
      const budget = restoreBudget(owner)
      const attempt = (tries: number): void => {
        latest.current.jumpTo(
          stored,
          (result) => {
            const shown = shownRef.current
            const stillShown = !cancelled && shown.tabId === tab.tabId && shown.key === key
            if (result === 'superseded' && tries < MAX_RESTORE_ATTEMPTS && stillShown) {
              frame = requestAnimationFrame(() => attempt(tries + 1))
              return
            }
            if (result === 'landed' || result === 'missing') {
              // Landed, or definitely gone: the bookmark has done its job.
              updateEntry(owner, () => undefined)
            } else {
              // Unreached (not yet loaded, out of pages, unread, or the reader took over): kept, with its charges.
              updateEntry(owner, (kept) => (kept.deferred ? kept : { ...kept, deferred: true }))
            }
            if (!stillShown) {
              return
            }
            restoringRef.current = null
            if (result === 'failed') {
              // History didn't load; the bookmark stays for the next reveal.
              return
            }
            if (result === 'superseded') {
              // Kept for a later remount; this view is past restoring, so a reveal won't pull the reader back.
              freshMountRef.current = false
              gaveUpRef.current = true
              latest.current.onGiveUp()
              return
            }
            freshMountRef.current = false
            if (result === 'landed') {
              cachedDetachedRef.current = null
              gestureRef.current = false
            }
          },
          budget,
          spent
        )
      }
      attempt(1)
    }
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
    }
  }, [isVisible, ready, tab, key])
  const restoring = useCallback(() => restoringRef.current !== null, [])
  const noteReaderGesture = useCallback(() => {
    gestureRef.current = true
  }, [])
  return { restoring, noteReaderGesture }
}
