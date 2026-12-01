import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type { HistoryJumpResult, NativeChatHistoryJumpBudget } from './use-native-chat-history-jump'
import {
  readingPositionOf,
  useNativeChatDetachedPosition,
  type NativeChatDetachedPosition
} from './native-chat-reading-row'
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
  takeOverEntry,
  updateEntry,
  type NativeChatReadingPosition,
  type ReadingPositionEntry
} from './native-chat-reading-position-entry'
import type { NativeChatItemLanding } from './native-chat-item-landing'

// Why: a chat view released while hidden comes back where its reader left off, not at the end.
// A newer read generation can supersede the first page while the chat's read owner reactivates.
const MAX_RESTORE_ATTEMPTS = 5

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
}): {
  restoring: () => boolean
  takeOver: (retire: boolean, at?: NativeChatReadingPosition) => void
} {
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
  // A bookmark a spent check left unreached: a later reveal restores it only if a refund reopened its allowance.
  const spentRef = useRef<{ tabId: string; key: string; epoch: number } | null>(null)
  // The bookmark this view's own leave last wrote: a reveal clears only that one, never a newer writer's.
  const ownEpochRef = useRef<{ tabId: string; key: string; epoch: number } | null>(null)
  const lastTabIdRef = useRef<string | undefined>(tab?.tabId)
  useLayoutEffect(() => {
    latest.current = { readerAtEnd, jumpTo, landLoaded, messageIdAt, waitingMessageIdAt, onGiveUp }
    shownRef.current = { tabId: tab?.tabId, key, life }
  })
  // Cached detached position from scroll events, used if a slot swap replaces DOM rows before cleanup runs.
  const cachedDetachedRef = useRef<NativeChatDetachedPosition | null>(null)
  useNativeChatDetachedPosition(
    cachedDetachedRef,
    scrollRef,
    isVisible && ready ? tab?.tabId : undefined,
    key,
    latest
  )
  // Swapping a persistent slot to another chat tab starts a fresh restore.
  useLayoutEffect(() => {
    if (lastTabIdRef.current !== tab?.tabId) {
      lastTabIdRef.current = tab?.tabId
      freshMountRef.current = true
      gaveUpRef.current = false
      restoringRef.current = null
      gestureRef.current = false
      cachedDetachedRef.current = null
      spentRef.current = null
    }
  }, [tab?.tabId])
  // Runs after the outgoing transcript's leave: the incoming one restores its own bookmark.
  useLayoutEffect(() => {
    freshMountRef.current = true
    gaveUpRef.current = false
    restoringRef.current = null
    gestureRef.current = false
    cachedDetachedRef.current = null
    spentRef.current = null
  }, [key])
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
      // Only a reader who actually left the newest rows and came back retires it; a wheel at the end moves nothing.
      if (next === null && gesture && own?.away && kept && (restoring || kept.deferred)) {
        // The reader went back to the newest rows themselves: the old bookmark has done its job.
        updateEntry({ tab, life, key, epoch: kept.epoch }, () => undefined)
        return
      }
      if (next === null && (freshMountRef.current || gaveUpRef.current || kept?.deferred)) {
        return
      }
      freshMountRef.current = false
      gaveUpRef.current = false
      // The place left stays this chat's until a frame captures another, so a reveal then swap can't read new rows.
      cachedDetachedRef.current = { tabId: tab.tabId, key, position: next }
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
    const kept = readEntry(tab, key)
    const spent = spentRef.current
    // Why: a page refunded after a spent check reopens the allowance; a row loaded meanwhile is no reason to move.
    const reopened =
      spent?.tabId === tab.tabId &&
      spent.key === key &&
      kept?.epoch === spent.epoch &&
      kept.pages < NATIVE_CHAT_RESTORE_MAX_PAGES
    const stored = freshMountRef.current || reopened ? kept : undefined
    spentRef.current = stored === undefined ? spent : null
    if (stored === undefined) {
      freshMountRef.current = false
      // A mounted view keeps its own offset, so the bookmark its own leave wrote goes; any other one stays.
      const own = ownEpochRef.current
      if (
        !gaveUpRef.current &&
        kept?.deferred === false &&
        own?.tabId === tab.tabId &&
        own.key === key &&
        own.epoch === kept.epoch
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
      freshMountRef.current = false
      const landing = latest.current.landLoaded(stored)
      if (landing === 'unloaded') {
        keepUnreached()
        spentRef.current = { tabId: tab.tabId, key, epoch: stored.epoch }
      } else {
        updateEntry(owner, () => undefined)
        if (landing === 'landed') {
          cachedDetachedRef.current = { tabId: tab.tabId, key, position: stored }
        }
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
            frame = requestAnimationFrame(() => {
              if (current() && !gestureRef.current) {
                attempt(tries + 1)
                return
              }
              keepUnreached()
              // This restore is over: the view stops counting as restoring, and a reveal won't retry it.
              if (current()) {
                restoringRef.current = null
                freshMountRef.current = false
              }
            })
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
            // Where the landing puts the reader, so a swap before any scroll leaves this chat's place, not the next one's.
            cachedDetachedRef.current = { tabId: tab.tabId, key, position: stored }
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
  // The reader's own scroll or an explicit navigation: a restore and its queued retry stop and the bookmark waits,
  // or with `retire` (the reader went to the newest rows) the bookmark is done; `at` is a navigation's known target.
  const takeOver = useCallback(
    (retire: boolean, at?: NativeChatReadingPosition) => {
      cancelRestoreRef.current()
      const restoring = restoringRef.current
      restoringRef.current = null
      freshMountRef.current = false
      const first = !gestureRef.current
      gestureRef.current = true
      const cached = cachedDetachedRef.current
      if (tab && (retire || at)) {
        // Where the navigation goes is known: the newest rows, or its target, until a frame captures more.
        cachedDetachedRef.current = {
          tabId: tab.tabId,
          key,
          position: retire ? null : (at ?? null)
        }
      } else if (cached) {
        // The first scroll starts a new movement: whether it leaves the newest rows is seen from here on.
        cachedDetachedRef.current = first
          ? { tabId: cached.tabId, key: cached.key, position: cached.position, stale: true }
          : { ...cached, stale: true }
      }
      if (tab) {
        takeOverEntry({ tab, life, key }, retire, restoring?.epoch)
      }
    },
    [tab, key, life]
  )
  return { restoring, takeOver }
}
