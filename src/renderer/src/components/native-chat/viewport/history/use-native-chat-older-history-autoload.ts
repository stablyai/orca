// Reobserve the prefetch sentinel after each page/reset to keep loading until prepends move it out; the virtualizer preserves position.

import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { NATIVE_CHAT_MAX_FILL_PAGES } from '#shared/native-chat/transcript/folding/native-chat-fill-page-limit'
import type { ChatFillOutcome } from '#shared/telemetry/schemas/telemetry-open-performance-schemas'
import type { NativeChatOlderPageResult } from '@/runtime/native-chat/session-read/native-chat-pagination'
import type { NativeChatCatchUp } from './native-chat-catch-up'
import {
  NATIVE_CHAT_FOLLOW_REARM_PX,
  readerGestureDirection,
  type ReaderGesture
} from '../scroll/native-chat-autoscroll'

function isNativeChatExposedBotHomeAtRest(
  botHome: { bot: { chatSessionId: string | null } | null; firstScreen: unknown } | undefined,
  session: { sessionId: string | null; readPhase: string; returnToLive?: unknown },
  scope: { agentId: string | null; inSheet: boolean; pagesHistory: boolean },
  exposedAtRest: boolean
): boolean {
  const id = botHome?.bot?.chatSessionId
  return (
    exposedAtRest &&
    !botHome?.firstScreen &&
    session.readPhase === 'ready' &&
    scope.agentId === null &&
    !scope.inSheet &&
    scope.pagesHistory &&
    session.returnToLive === undefined &&
    id != null &&
    id === session.sessionId
  )
}

export function handleNativeChatOlderHistoryGesture(
  gesture: ReaderGesture | undefined,
  homeRestManual: boolean,
  showOlderHistory: boolean,
  requestOlderHistory: () => void,
  askForOlder: () => void
): void {
  const direction = gesture ? readerGestureDirection(gesture) : 1
  if (direction === 1 || (homeRestManual && direction >= 0)) {
    return
  }
  if (homeRestManual && showOlderHistory) {
    requestOlderHistory()
  }
  askForOlder()
}

const NATIVE_CHAT_OLDER_HISTORY_PREFETCH_PX = 600

export type NativeChatOlderHistoryAutoload = {
  sentinelRef: (node: HTMLElement | null) => void
  /** Offer manual loading after failure/no progress or without IntersectionObserver. */
  isAutoLoadEnabled: boolean
  offerManualPaging: (mode?: 'fill-only') => void
  /** The last read of this history failed (not merely empty), so the row offers a retry. */
  loadFailed: boolean
  /** Manual load: clears a failure so auto-load resumes if it succeeds. */
  loadEarlierManually: () => void
  /** Handle a reader scroll gesture for older-history intent. */
  handleGesture: (gesture?: ReaderGesture) => void
  /** The lane's load, recording a failure so any caller's (a history jump's) shows the error. */
  loadEarlier: () => Promise<NativeChatOlderPageResult>
}

export function useNativeChatOlderHistoryAutoload({
  scrollRef,
  historyKey,
  isVisible,
  hasMore,
  autoLoad = true,
  manualAtRest = false,
  botHomeAtRest,
  pausesFill = false,
  catchUp = null,
  fillsWhileWaiting = false,
  onManualLoad,
  onAskForOlder,
  loadingEarlier,
  loadEarlier
}: {
  scrollRef: React.RefObject<HTMLElement | null>
  /** Include the paging generation so reconnects/resets clear old failures. */
  historyKey: string
  isVisible: boolean
  hasMore: boolean
  autoLoad?: boolean
  /** Exposed retained Home page at rest: stop automatic reads until explicit intent. */
  manualAtRest?: boolean
  botHomeAtRest?: Parameters<typeof isNativeChatExposedBotHomeAtRest>
  /** Nothing fills in above text the reader has selected on a short page. */
  pausesFill?: boolean
  /** Auto-load waits for the newest rows so older ones never draw first; once that fails, the row offers a manual load. */
  catchUp?: NativeChatCatchUp
  /** A short page standing at the end fills during a slow wait: rows landing above it move nothing. */
  fillsWhileWaiting?: boolean
  onManualLoad?: () => void
  onAskForOlder?: () => void
  loadingEarlier: boolean
  /** Joins the page already in flight, if any. */
  loadEarlier: () => Promise<NativeChatOlderPageResult>
}): NativeChatOlderHistoryAutoload {
  const [sentinel, setSentinel] = useState<HTMLElement | null>(null)
  // A swapped transcript must not inherit another history’s failure.
  const [manualHistoryKey, setManualHistoryKey] = useState<string | null>(null)
  const [fillStoppedHistoryKey, setFillStoppedHistoryKey] = useState<string | null>(null)
  const [readFailedHistoryKey, setReadFailedHistoryKey] = useState<string | null>(null)
  // A result for a history that's no longer shown must not touch the current one's state.
  const currentKey = useRef(historyKey)
  const fillRef = useRef<{ key: string; pages: number; counted: boolean; duringWait?: boolean }>({
    key: '',
    pages: 0,
    counted: false
  })
  useEffect(() => {
    currentKey.current = historyKey
  })
  // Any page load (a retry, a history jump) starts fresh; only a failure brings the error back.
  const [wasLoading, setWasLoading] = useState(loadingEarlier)
  if (loadingEarlier !== wasLoading) {
    setWasLoading(loadingEarlier)
    if (loadingEarlier) {
      setReadFailedHistoryKey(null)
    }
  }

  const isManualAtRest =
    manualAtRest ||
    (botHomeAtRest !== undefined && isNativeChatExposedBotHomeAtRest(...botHomeAtRest))
  const canObserve = typeof IntersectionObserver !== 'undefined'
  const isFillStopped = !autoLoad && fillStoppedHistoryKey === historyKey
  const isAutoLoadEnabled =
    canObserve &&
    !isManualAtRest &&
    manualHistoryKey !== historyKey &&
    !isFillStopped &&
    catchUp !== 'failed'
  const fillsWait = catchUp === 'waiting' && fillsWhileWaiting
  const onlyFills = !autoLoad || fillsWait
  useEffect(() => {
    if (!fillsWait) {
      fillRef.current.duringWait = false
    }
  }, [fillsWait])
  const shouldObserve =
    (!onlyFills || !pausesFill) &&
    isAutoLoadEnabled &&
    (catchUp === null || fillsWait) &&
    isVisible &&
    hasMore &&
    !loadingEarlier

  // Let the lane own in-flight state so abandoned reads cannot strand a latch; stop on no progress to prevent endless observer reloads.
  const loadRecorded = (): Promise<NativeChatOlderPageResult> => {
    const key = historyKey
    // Cleared now too: a read can settle before the render that commits its loading state.
    setReadFailedHistoryKey(null)
    return loadEarlier().then((result) => {
      // Any caller's failure stops auto-load too, so the row shows the error instead of retrying.
      if (key === currentKey.current && (result === 'failed' || result === 'unchanged')) {
        setManualHistoryKey(key)
        if (result === 'failed') {
          setReadFailedHistoryKey(key)
        }
      }
      return result
    })
  }
  const loadPage = (): void => {
    void loadRecorded()
  }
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
      if (!shouldObserve) {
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
        // The first read of a wait publishes a new paging generation, which must not renew the limit.
        const sameWait = fillsWait && fillRef.current.duringWait
        if (fillRef.current.key !== historyKey && !sameWait) {
          fillRef.current = { key: historyKey, pages: 0, counted: false }
        }
        // Pages that draw nothing taller count too, so a long folded past stops here.
        const fill = fillRef.current
        if (fill.pages >= NATIVE_CHAT_MAX_FILL_PAGES) {
          countFill('cap')
          setFillStoppedHistoryKey(historyKey)
          return 'latched'
        }
        fillRef.current = {
          ...fill,
          key: historyKey,
          pages: fill.pages + 1,
          duringWait: fillsWait
        }
      }
      return loadRecorded()
    }
  )

  const loadEarlierManually = (): void => {
    onManualLoad?.()
    setManualHistoryKey(null)
    setFillStoppedHistoryKey(null)
    setReadFailedHistoryKey(null)
    loadPage()
  }

  // Paging resets must recheck range even if loading never toggled.
  useEffect(() => {
    const root = scrollRef.current
    if (!shouldObserve || !sentinel || !root) {
      return
    }
    let observing = true
    let inFlight = false
    const observer = new IntersectionObserver(
      (entries) => {
        if (!observing || inFlight) {
          return
        }
        if (!entries.at(-1)?.isIntersecting) {
          onFillEnd('full')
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
  }, [scrollRef, sentinel, shouldObserve, historyKey, onlyFills])

  const handleGesture = useCallback(
    (gesture?: ReaderGesture) =>
      handleNativeChatOlderHistoryGesture(
        gesture,
        isManualAtRest,
        hasMore,
        () => onManualLoad?.(),
        () => onAskForOlder?.()
      ),
    [isManualAtRest, hasMore, onManualLoad, onAskForOlder]
  )

  return {
    sentinelRef: setSentinel,
    isAutoLoadEnabled,
    offerManualPaging: (mode) =>
      mode === 'fill-only' ? setFillStoppedHistoryKey(historyKey) : setManualHistoryKey(historyKey),
    loadFailed: readFailedHistoryKey === historyKey,
    loadEarlierManually,
    handleGesture,
    loadEarlier: loadRecorded
  }
}
