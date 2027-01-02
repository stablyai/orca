// Reobserve the prefetch sentinel after each page/reset to keep loading until prepends move it out; the virtualizer preserves position.

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { NativeChatCatchUp } from './native-chat-catch-up'
import { hasTranscriptSelection } from './use-native-chat-selected-history'
import { NATIVE_CHAT_FOLLOW_REARM_PX } from '../scroll/native-chat-autoscroll'
import { NATIVE_CHAT_MAX_FILL_PAGES } from '#shared/native-chat/transcript/folding/native-chat-fill-page-limit'
import type { ChatFillOutcome } from '#shared/telemetry/schemas/telemetry-open-performance-schemas'
import type { NativeChatOlderPageResult } from '@/runtime/native-chat/session-read/native-chat-pagination'

const NATIVE_CHAT_OLDER_HISTORY_PREFETCH_PX = 600

type ShortPageFillState = {
  key: string
  pages: number
  counted: boolean
  duringWait?: boolean
}

type BrowseStallState = {
  key: string
  stalledPages: number
  lastScrollHeight: number | null
}

const EMPTY_BROWSE_STALL: BrowseStallState = { key: '', stalledPages: 0, lastScrollHeight: null }

function nextShortPageFill(
  current: ShortPageFillState,
  historyKey: string,
  fillsWait: boolean
): { next: ShortPageFillState; capped: boolean } {
  // The first read of a wait publishes a new paging generation, which must not renew the limit.
  const reuse = current.key === historyKey || (fillsWait && current.duringWait === true)
  const base = reuse ? current : { key: historyKey, pages: 0, counted: false }
  // Pages that draw nothing taller count too, so a long folded past stops here.
  if (base.pages >= NATIVE_CHAT_MAX_FILL_PAGES) {
    return { next: base, capped: true }
  }
  return {
    next: { ...base, key: historyKey, pages: base.pages + 1, duringWait: fillsWait },
    capped: false
  }
}

function nextBrowseStall(
  current: BrowseStallState,
  historyKey: string,
  scrollHeight: number
): { next: BrowseStallState; capped: boolean } {
  const grew =
    current.key !== historyKey ||
    current.lastScrollHeight === null ||
    scrollHeight > current.lastScrollHeight
  if (grew) {
    return {
      next: { key: historyKey, stalledPages: 1, lastScrollHeight: scrollHeight },
      capped: false
    }
  }
  if (current.stalledPages >= NATIVE_CHAT_MAX_FILL_PAGES) {
    return { next: { ...current, lastScrollHeight: scrollHeight }, capped: true }
  }
  return {
    next: {
      key: historyKey,
      stalledPages: current.stalledPages + 1,
      lastScrollHeight: scrollHeight
    },
    capped: false
  }
}

type ManualRead = { key: string; phase: 'ready' | 'reading' | 'applied' | 'shown' }

function useManualPaging(key: string, isVisible: boolean, hasMore: boolean) {
  const [attempt, setAttempt] = useState<ManualRead | 'cancelled' | null>(null)
  const pending = useRef(false)
  const read = attempt === 'cancelled' ? null : attempt
  const ready: ManualRead = { key, phase: 'ready' }
  if (read && (read.key !== key || !hasMore)) {
    // Drop the old control now, but don't overlap its last read with the new history.
    setAttempt(read.phase === 'reading' ? 'cancelled' : null)
  } else if (read && !isVisible && read.phase !== 'ready') {
    setAttempt(ready)
  }

  function start(load: () => Promise<NativeChatOlderPageResult>) {
    if (pending.current) {
      return null
    }
    const request: ManualRead = { key, phase: 'reading' }
    pending.current = true
    setAttempt(request)
    return load().then((result) => {
      pending.current = false
      setAttempt((current) => {
        if (current !== request) {
          return current === 'cancelled' ? null : current
        }
        return result === 'applied' ? { key, phase: 'applied' } : ready
      })
      return result
    })
  }

  const loading = read?.phase === 'reading' || read?.phase === 'applied'
  return {
    read,
    loading,
    canLoad: attempt !== 'cancelled',
    start,
    stop: () => setAttempt(ready),
    // Keep focus until the sentinel leaves the prefetch range, then rearm normal browsing.
    shown: () => setAttempt({ key, phase: 'shown' }),
    reset: () => setAttempt(null)
  }
}

export type NativeChatOlderHistoryAutoload = {
  sentinelRef: (node: HTMLElement | null) => void
  /** Offer manual loading after failure/no progress or without IntersectionObserver. */
  isAutoLoadEnabled: boolean
  offerManualPaging: (mode?: 'fill-only') => void
  /** The last read of this history failed (not merely empty), so the row offers a retry. */
  loadFailed: boolean
  /** Keep the manual control mounted across the reads that one press starts. */
  manualLoad?: 'loading' | 'ready'
  /** Manual load: clears a failure so auto-load resumes if it succeeds. */
  loadEarlierManually: () => void
  /** Upward scroll intent at the top starts one fresh bounded fill batch (or loads once without an observer). Returns true when handled in short-page fill mode so the reader stays out of browsing. */
  onTopScrollIntent: () => boolean
  /** The lane's load, recording a failure so any caller's (a history jump's) shows the error. */
  loadEarlier: () => Promise<NativeChatOlderPageResult>
}

export function useNativeChatOlderHistoryAutoload({
  scrollRef,
  historyKey,
  isVisible,
  hasMore,
  autoLoad = true,
  pausesFill = false,
  selectionRootRef,
  catchUp = null,
  fillsWhileWaiting = false,
  onManualLoad,
  loadingEarlier,
  loadEarlier
}: {
  scrollRef: React.RefObject<HTMLElement | null>
  /** Include the paging generation so reconnects/resets clear old failures. */
  historyKey: string
  isVisible: boolean
  hasMore: boolean
  autoLoad?: boolean
  /** Nothing fills in above text the reader has selected on a short page. */
  pausesFill?: boolean
  /** Transcript root checked synchronously before committing an in-flight short-page fill. */
  selectionRootRef?: React.RefObject<HTMLElement | null>
  /** Auto-load waits for the newest rows so older ones never draw first; once that fails, the row offers a manual load. */
  catchUp?: NativeChatCatchUp
  /** A short page fills during a slow wait instead of leaving the pane mostly blank. */
  fillsWhileWaiting?: boolean
  onManualLoad?: () => void
  loadingEarlier: boolean
  /** Joins the page already in flight, if any. */
  loadEarlier: (options?: { shouldStop?: () => boolean }) => Promise<NativeChatOlderPageResult>
}): NativeChatOlderHistoryAutoload {
  const [sentinel, setSentinel] = useState<HTMLElement | null>(null)
  const manual = useManualPaging(historyKey, isVisible, hasMore)
  const [fillStoppedHistoryKey, setFillStoppedHistoryKey] = useState<string | null>(null)
  const [readFailedHistoryKey, setReadFailedHistoryKey] = useState<string | null>(null)
  // A result for a history that's no longer shown must not touch the current one's state.
  const currentKey = useRef(historyKey)
  const pausesFillRef = useRef(pausesFill)
  const fillRef = useRef<ShortPageFillState>({ key: '', pages: 0, counted: false })
  const browseStallRef = useRef<BrowseStallState>(EMPTY_BROWSE_STALL)
  useLayoutEffect(() => {
    currentKey.current = historyKey
    pausesFillRef.current = pausesFill
  }, [historyKey, pausesFill])
  // Any page load (a retry, a history jump) starts fresh; only a failure brings the error back.
  const [wasLoading, setWasLoading] = useState(loadingEarlier)
  if (loadingEarlier !== wasLoading) {
    setWasLoading(loadingEarlier)
    if (loadingEarlier) {
      setReadFailedHistoryKey(null)
    }
  }

  const canObserve = typeof IntersectionObserver !== 'undefined'
  const isFillStopped = !autoLoad && fillStoppedHistoryKey === historyKey
  const isAutoLoadEnabled =
    canObserve && manual.read?.phase !== 'ready' && !isFillStopped && catchUp !== 'failed'
  const fillsWait = catchUp === 'waiting' && fillsWhileWaiting
  const onlyFills = !manual.loading && (!autoLoad || fillsWait)
  useEffect(() => {
    if (!fillsWait) {
      fillRef.current.duringWait = false
    }
  }, [fillsWait])
  const canLoad = isVisible && hasMore && !loadingEarlier && manual.canLoad
  const shouldAutoLoad =
    (!onlyFills || !pausesFill) && isAutoLoadEnabled && (catchUp === null || fillsWait)
  const shouldObserve =
    canLoad && (manual.loading ? manual.read?.phase === 'applied' : shouldAutoLoad)

  // Let the lane own in-flight state so abandoned reads cannot strand a latch; stop on no progress to prevent endless observer reloads.
  const loadRecorded = (options?: {
    cancelOnSelection?: boolean
  }): Promise<NativeChatOlderPageResult> => {
    const key = historyKey
    let canceledForSelection = false
    const shouldStop = options?.cancelOnSelection
      ? () => {
          if (pausesFillRef.current || hasTranscriptSelection(selectionRootRef?.current ?? null)) {
            canceledForSelection = true
            return true
          }
          return false
        }
      : undefined
    // Cleared now too: a read can settle before the render that commits its loading state.
    setReadFailedHistoryKey(null)
    const record = (result: NativeChatOlderPageResult) => {
      if (
        result === 'superseded' &&
        canceledForSelection &&
        fillRef.current.key === key &&
        fillRef.current.pages > 0
      ) {
        fillRef.current = { ...fillRef.current, pages: fillRef.current.pages - 1 }
      }
      // Any caller's failure stops auto-load too, so the row shows the error instead of retrying.
      if (key === currentKey.current && (result === 'failed' || result === 'unchanged')) {
        manual.stop()
        if (result === 'failed') {
          setReadFailedHistoryKey(key)
        }
      }
      return result
    }
    const page = shouldStop ? loadEarlier({ shouldStop }) : loadEarlier()
    return page.then(record, () => record('failed'))
  }
  // A short transcript can grow without changing the scroller's height.
  const transcriptHeight = (root: HTMLElement) =>
    selectionRootRef?.current?.scrollHeight ?? root.scrollHeight
  // How filling a short page ended, once per fill that read anything.
  const countFill = (outcome: ChatFillOutcome): void => {
    const fill = fillRef.current
    if (!autoLoad && fill.key === historyKey && fill.pages > 0 && !fill.counted) {
      fill.counted = true
      window.api?.telemetryCountOpen?.({ kind: 'chat_fill', outcome })
    }
  }
  const onFillEnd = useEffectEvent(countFill)
  useEffect(() => {
    if (isVisible && !hasMore) {
      onFillEnd('all_shown')
    }
  }, [hasMore, isVisible])
  // Lane callbacks change identity with their state; the observer must not.
  const loadPageFromObserver = useEffectEvent(
    (root: HTMLElement): Promise<NativeChatOlderPageResult> | 'latched' | null => {
      if (!shouldObserve || manual.read?.phase === 'shown') {
        return null
      }
      if (onlyFills) {
        if (root.clientHeight <= 0) {
          return null
        }
        if (root.scrollHeight > root.clientHeight + NATIVE_CHAT_FOLLOW_REARM_PX) {
          countFill('full')
          return null
        }
        const { next, capped } = nextShortPageFill(fillRef.current, historyKey, fillsWait)
        fillRef.current = next
        if (capped) {
          countFill('cap')
          setFillStoppedHistoryKey(historyKey)
          return 'latched'
        }
      } else {
        // Bound consecutive zero-height browse pages so folded backlogs cannot run away to OOM.
        const { next, capped } = nextBrowseStall(
          browseStallRef.current,
          historyKey,
          manual.loading ? transcriptHeight(root) : root.scrollHeight
        )
        browseStallRef.current = next
        if (manual.loading && next.stalledPages === 1) {
          manual.shown()
          return null
        }
        if (capped) {
          manual.stop()
          return 'latched'
        }
      }
      return manual.loading
        ? manual.start(loadRecorded)
        : loadRecorded(onlyFills ? { cancelOnSelection: true } : undefined)
    }
  )

  const loadEarlierManually = (): void => {
    const root = scrollRef.current
    if (!root || !canLoad || manual.loading || (isAutoLoadEnabled && !manual.read)) {
      return
    }
    onManualLoad?.()
    browseStallRef.current = {
      key: historyKey,
      stalledPages: 1,
      lastScrollHeight: transcriptHeight(root)
    }
    setFillStoppedHistoryKey(null)
    void manual.start(loadRecorded)
  }

  const onTopScrollIntent = (): boolean => {
    const root = scrollRef.current
    const isShortFill =
      !autoLoad &&
      root !== null &&
      root.clientHeight > 0 &&
      root.scrollHeight <= root.clientHeight + NATIVE_CHAT_FOLLOW_REARM_PX
    if (
      !canLoad ||
      pausesFill ||
      manual.read ||
      // askForOlder clears catch-up on the next render, after this gesture renews the fill.
      (catchUp !== null && !(isShortFill && isFillStopped))
    ) {
      return isShortFill && isVisible && hasMore
    }
    if (isFillStopped) {
      fillRef.current = { key: historyKey, pages: 0, counted: fillRef.current.counted }
      setFillStoppedHistoryKey(null)
      if (!canObserve) {
        void loadRecorded()
      }
      return isShortFill
    }
    if (!isAutoLoadEnabled) {
      void loadRecorded()
      return isShortFill
    }
    return isShortFill
  }

  const onRangeExit = useEffectEvent((root: HTMLElement) => {
    const lastHeight = browseStallRef.current.lastScrollHeight
    if (manual.loading && lastHeight !== null && transcriptHeight(root) <= lastHeight) {
      manual.stop()
    } else {
      manual.reset()
    }
    browseStallRef.current = EMPTY_BROWSE_STALL
    countFill('full')
  })
  // Recheck each applied page even if React batched its loading states into one render.
  useEffect(() => {
    const root = scrollRef.current
    if (!shouldObserve || !sentinel || !root) {
      return
    }
    if (!canObserve) {
      const frame = requestAnimationFrame(() => void loadPageFromObserver(root))
      return () => cancelAnimationFrame(frame)
    }
    let observing = true
    let inFlight = false
    const observer = new IntersectionObserver(
      (entries) => {
        if (!observing || inFlight) {
          return
        }
        if (!entries.at(-1)?.isIntersecting) {
          onRangeExit(root)
          return
        }
        const pending = loadPageFromObserver(root)
        if (pending === 'latched') {
          observing = false
          observer.disconnect()
        } else if (pending) {
          inFlight = true
          void pending.then(
            (result) => {
              inFlight = false
              if (result === 'failed' || result === 'unchanged') {
                observing = false
                observer.disconnect()
              }
            },
            () => {
              inFlight = false
            }
          )
        }
      },
      onlyFills
        ? { root, rootMargin: '0px', threshold: [0, 1] }
        : { root, rootMargin: `${NATIVE_CHAT_OLDER_HISTORY_PREFETCH_PX}px 0px 0px 0px` }
    )
    observer.observe(sentinel)
    return () => {
      observing = false
      observer.disconnect()
    }
  }, [scrollRef, sentinel, shouldObserve, historyKey, onlyFills, manual.read, canObserve])

  return {
    sentinelRef: setSentinel,
    manualLoad: manual.read ? (manual.loading ? 'loading' : 'ready') : undefined,
    isAutoLoadEnabled,
    offerManualPaging: (mode) =>
      mode === 'fill-only' ? setFillStoppedHistoryKey(historyKey) : manual.stop(),
    loadFailed: readFailedHistoryKey === historyKey,
    loadEarlierManually,
    onTopScrollIntent,
    loadEarlier: loadRecorded
  }
}
