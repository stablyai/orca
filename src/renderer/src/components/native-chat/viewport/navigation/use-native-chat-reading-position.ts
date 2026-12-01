import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type { HistoryJumpResult, NativeChatHistoryJumpBudget } from './use-native-chat-history-jump'
import { nativeChatRowDrawnAbove } from '../virtualization/use-native-chat-viewport-align'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  NativeChatViewTabContext,
  nativeChatViewLifeOf,
  writeNativeChatViewMemory
} from '../../pane/ownership/native-chat-view-memory'
import {
  NATIVE_CHAT_RESTORE_MAX_PAGES,
  nativeChatRestoreIdentity,
  nextEpoch,
  readEntry,
  restoreBudget,
  updateEntry,
  type NativeChatReadingPosition,
  type ReadingPositionEntry
} from './native-chat-reading-position-entry'
import type { NativeChatItemLanding } from './native-chat-item-landing'

// Why: a chat view released while hidden comes back where its reader left off, not at the end.
// A newer read generation can supersede the first page while the chat's read owner reactivates.
const MAX_RESTORE_ATTEMPTS = 5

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
  landLoaded,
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
    /** The chat and transcript this restore is for (`nativeChatRestoreIdentity`). */
    identity: string
  ) => void
  /** A bookmark whose pages are spent: lands only on a row already loaded, never reading or holding history. */
  landLoaded: (position: NativeChatReadingPosition) => NativeChatItemLanding
  /** History never became readable this reveal (every try superseded): the view opens as it would unbookmarked. */
  onGiveUp: () => void
}): { restoring: () => boolean; noteReaderGesture: () => void } {
  const tab = useContext(NativeChatViewTabContext)
  const key = `reading-position:${positionKey}`
  // This lifetime of the tab: a view that outlives its tab's close writes nothing into a reopened one.
  const life = useMemo(() => (tab ? nativeChatViewLifeOf(tab) : null), [tab])
  // A reveal of a view that stayed mounted already holds its offset; only a fresh mount, or one whose restore
  // failed to load history, restores.
  const freshMountRef = useRef(true)
  // The restore in flight; an effect replay (StrictMode, a hide mid-restore) keeps the bookmark and retries it.
  const restoringRef = useRef<ReadingPositionEntry | null>(null)
  // A restore that never read history: its bookmark waits for a later remount unless the reader moves on.
  const gaveUpRef = useRef(false)
  // The reader scrolled since this chat showed: only then may leaving replace a bookmark a restore is still on.
  const gestureRef = useRef(false)
  // Stops the restore's queued retry when the view leaves or swaps, before passive cleanup runs.
  const cancelRestoreRef = useRef<() => void>(() => {})
  const latest = useRef({
    readerAtEnd,
    jumpTo,
    landLoaded,
    messageIdAt,
    waitingMessageIdAt,
    onGiveUp
  })
  // The chat, transcript and tab lifetime now committed: a restore settling for another leaves this one's refs alone.
  const shownRef = useRef({ tabId: tab?.tabId, key, life })
  // Cached detached position from scroll events, used if a slot swap replaces DOM rows before cleanup runs;
  // `stale` once the reader scrolls again, until the next frame captures where they went.
  const cachedDetachedRef = useRef<{
    tabId: string
    key: string
    position: NativeChatReadingPosition | null
    stale?: true
  } | null>(null)
  // The bookmark this view's own leave last wrote: a reveal clears only that one, never a newer writer's.
  const ownEpochRef = useRef<{ tabId: string; key: string; epoch: number } | null>(null)
  const lastTabIdRef = useRef<string | undefined>(tab?.tabId)
  useLayoutEffect(() => {
    latest.current = { readerAtEnd, jumpTo, landLoaded, messageIdAt, waitingMessageIdAt, onGiveUp }
    shownRef.current = { tabId: tab?.tabId, key, life }
  })
  // Swapping a persistent slot to another chat tab starts a fresh restore.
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
  // Runs after the outgoing transcript's leave: the incoming one restores its own bookmark.
  useLayoutEffect(() => {
    freshMountRef.current = true
    gaveUpRef.current = false
    restoringRef.current = null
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
      cancelRestoreRef.current()
      // One gesture leaves one place: a later reveal starts without it.
      const gesture = gestureRef.current
      gestureRef.current = false
      const kept = readEntry(tab, key)
      const restoring = restoringRef.current !== null
      if (restoring) {
        restoringRef.current = null
        // The reader took over mid-restore: their place replaces the bookmark below.
        if (!gesture) {
          return
        }
      } else if (kept?.deferred && !gesture) {
        // Why: programmatic scrolls (a landing, new rows) move the view too; only the reader's own replace it.
        return
      }
      const cached = cachedDetachedRef.current
      const own = cached && cached.tabId === tab.tabId && cached.key === key ? cached : null
      // Where the reader was before their last scroll can't replace the bookmark a restore is on.
      if (own?.stale && (restoring || kept?.deferred)) {
        return
      }
      const next = own
        ? own.position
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
      const epoch = next === null ? null : nextEpoch(kept)
      ownEpochRef.current = epoch === null ? null : { tabId: tab.tabId, key, epoch }
      writeNativeChatViewMemory(
        tab,
        key,
        next === null || epoch === null ? undefined : { ...next, epoch, pages: 0, deferred: false },
        KEPT_TRANSCRIPTS_PER_TAB,
        life
      )
    }
  }, [isVisible, ready, tab, key, scrollRef, life])
  // Why passive: a reveal's passive cleanups (the history jump aborts on a visibility change) run first.
  useEffect(() => {
    if (!isVisible || !ready || !tab) {
      return
    }
    let cancelled = false
    let frame = 0
    const cancel = (): void => {
      cancelled = true
      cancelAnimationFrame(frame)
    }
    cancelRestoreRef.current = cancel
    const stored = freshMountRef.current ? readEntry(tab, key) : undefined
    if (stored === undefined) {
      freshMountRef.current = false
      // A mounted view keeps its own offset, so the bookmark its own leave wrote goes; any other one stays.
      const observed = readEntry(tab, key)
      const own = ownEpochRef.current
      if (
        !gaveUpRef.current &&
        observed?.deferred === false &&
        own?.tabId === tab.tabId &&
        own.key === key &&
        own.epoch === observed.epoch
      ) {
        updateEntry({ tab, life, key, epoch: own.epoch }, () => undefined)
      }
      return cancel
    }
    const owner = { tab, life, key, epoch: stored.epoch }
    const keepUnreached = (): void => {
      updateEntry(owner, (kept) => (kept.deferred ? kept : { ...kept, deferred: true }))
    }
    if (stored.pages >= NATIVE_CHAT_RESTORE_MAX_PAGES) {
      // Spent: only a row already loaded is landed on; otherwise nothing is read, held or scrolled.
      if (latest.current.landLoaded(stored) === 'unloaded') {
        // Still eligible: a page in flight may yet be refunded, so a later reveal checks the allowance again.
        keepUnreached()
      } else {
        freshMountRef.current = false
        updateEntry(owner, () => undefined)
      }
      return cancel
    }
    restoringRef.current = stored
    const budget = restoreBudget(owner)
    const identity = nativeChatRestoreIdentity(tab.tabId, positionKey)
    const current = (): boolean => {
      const shown = shownRef.current
      return !cancelled && shown.tabId === tab.tabId && shown.key === key && shown.life === life
    }
    const attempt = (tries: number): void => {
      latest.current.jumpTo(
        stored,
        (result) => {
          if (result === 'superseded' && tries < MAX_RESTORE_ATTEMPTS && current()) {
            // The reader may scroll before the frame; then the bookmark waits instead of moving them.
            frame = requestAnimationFrame(() =>
              current() && !gestureRef.current ? attempt(tries + 1) : keepUnreached()
            )
            return
          }
          if (result === 'landed' || result === 'missing') {
            // Landed, or definitely gone: the bookmark has done its job.
            updateEntry(owner, () => undefined)
          } else {
            // Unreached (not yet loaded, out of pages, unread, or the reader took over): kept, with its charges.
            keepUnreached()
          }
          if (!current()) {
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
          }
        },
        budget,
        identity
      )
    }
    attempt(1)
    return cancel
  }, [isVisible, ready, tab, key, life, positionKey])
  const restoring = useCallback(() => restoringRef.current !== null, [])
  const noteReaderGesture = useCallback(() => {
    gestureRef.current = true
    const cached = cachedDetachedRef.current
    if (cached) {
      cachedDetachedRef.current = { ...cached, stale: true }
    }
  }, [])
  return { restoring, noteReaderGesture }
}
