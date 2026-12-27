// Reobserve the prefetch sentinel after each page/reset to keep loading until prepends move it out; the virtualizer preserves position.

import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { NATIVE_CHAT_FOLLOW_REARM_PX } from '../scroll/native-chat-autoscroll'
import { NATIVE_CHAT_MAX_FILL_PAGES } from '#shared/native-chat/transcript/folding/native-chat-fill-page-limit'
import type { NativeChatOlderPageResult } from '@/runtime/native-chat/session-read/native-chat-pagination'

export const NATIVE_CHAT_OLDER_HISTORY_PREFETCH_PX = 600

export type NativeChatOlderHistoryAutoload = {
  sentinelRef: (node: HTMLElement | null) => void
  /** Offer manual loading after failure/no progress or without IntersectionObserver. */
  isAutoLoadEnabled: boolean
  offerManualPaging: (mode?: 'fill-only') => void
  /** The last read of this history failed (not merely empty), so the row offers a retry. */
  loadFailed: boolean
  /** Manual load: clears a failure so auto-load resumes if it succeeds. */
  loadEarlierManually: () => void
  /** The lane's load, recording a failure so any caller's (a history jump's) shows the error. */
  loadEarlier: () => Promise<NativeChatOlderPageResult>
}

export function useNativeChatOlderHistoryAutoload({
  scrollRef,
  contentRef,
  historyKey,
  isVisible,
  hasMore,
  autoLoad = true,
  awaitsCurrent = false,
  catchUpFailed = false,
  onManualLoad,
  loadingEarlier,
  loadEarlier
}: {
  scrollRef: React.RefObject<HTMLElement | null>
  contentRef?: React.RefObject<HTMLElement | null>
  /** Include the paging generation so reconnects/resets clear old failures. */
  historyKey: string
  isVisible: boolean
  hasMore: boolean
  autoLoad?: boolean
  /** The newest rows are still on their way; auto-load waits so older ones never draw first. */
  awaitsCurrent?: boolean
  /** That wait has no known end, so the row offers manual loading until it does. */
  catchUpFailed?: boolean
  onManualLoad?: () => void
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
  const fillRef = useRef({ key: '', pages: 0, height: 0 })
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

  const canObserve = typeof IntersectionObserver !== 'undefined'
  const isFillStopped = !autoLoad && fillStoppedHistoryKey === historyKey
  const isAutoLoadEnabled =
    canObserve &&
    manualHistoryKey !== historyKey &&
    !isFillStopped &&
    !(awaitsCurrent && catchUpFailed)
  const shouldObserve =
    isAutoLoadEnabled && !awaitsCurrent && isVisible && hasMore && !loadingEarlier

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
  // Lane callbacks change identity with their state; the observer must not.
  const loadPageFromObserver = useEffectEvent(
    (root: HTMLElement): Promise<NativeChatOlderPageResult> | 'latched' | null => {
      if (!shouldObserve) {
        return null
      }
      if (!autoLoad) {
        const content = contentRef?.current
        if (
          !content ||
          root.clientHeight <= 0 ||
          root.scrollHeight > root.clientHeight + NATIVE_CHAT_FOLLOW_REARM_PX
        ) {
          return null
        }
        if (fillRef.current.key !== historyKey) {
          fillRef.current = { key: historyKey, pages: 0, height: 0 }
        }
        const height = content.offsetHeight
        if (
          (fillRef.current.pages > 0 && height <= fillRef.current.height) ||
          fillRef.current.pages >= NATIVE_CHAT_MAX_FILL_PAGES
        ) {
          setFillStoppedHistoryKey(historyKey)
          return 'latched'
        }
        fillRef.current = { key: historyKey, pages: fillRef.current.pages + 1, height }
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
        if (!observing || inFlight || !entries.at(-1)?.isIntersecting) {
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
      autoLoad
        ? { root, rootMargin: `${NATIVE_CHAT_OLDER_HISTORY_PREFETCH_PX}px 0px 0px 0px` }
        : { root, rootMargin: '0px', threshold: [0, 1] }
    )
    observer.observe(sentinel)
    return () => {
      observing = false
      observer.disconnect()
    }
  }, [scrollRef, sentinel, shouldObserve, historyKey, autoLoad])

  return {
    sentinelRef: setSentinel,
    isAutoLoadEnabled,
    offerManualPaging: (mode) =>
      mode === 'fill-only' ? setFillStoppedHistoryKey(historyKey) : setManualHistoryKey(historyKey),
    loadFailed: readFailedHistoryKey === historyKey,
    loadEarlierManually,
    loadEarlier: loadRecorded
  }
}
