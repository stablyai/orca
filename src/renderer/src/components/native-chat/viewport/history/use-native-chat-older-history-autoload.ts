// Reobserve the prefetch sentinel after each page/reset to keep loading until prepends move it out; the virtualizer preserves position.

import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import {
  NATIVE_CHAT_RESTORE_MAX_PAGES,
  NATIVE_CHAT_HISTORY_JUMP_MAX_PAGES,
  type NativeChatOlderPageResult
} from './native-chat-pagination'
import { hasMeasurableViewport } from '../scroll/native-chat-autoscroll'
import { scheduleAfterInputQuiet } from '@/lib/window-activity/input-quiet-scheduler'

export const NATIVE_CHAT_OLDER_HISTORY_PREFETCH_PX = 600

export type NativeChatOlderHistoryAutoload = {
  sentinelRef: (node: HTMLElement | null) => void
  /** Offer manual loading after failure/no progress or without IntersectionObserver. */
  isAutoLoadEnabled: boolean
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
  onManualLoad,
  loadingEarlier,
  loadEarlier
}: {
  scrollRef: React.RefObject<HTMLElement | null>
  contentRef: React.RefObject<HTMLElement | null>
  /** Include the paging generation so reconnects/resets clear old failures. */
  historyKey: string
  isVisible: boolean
  hasMore: boolean
  autoLoad?: boolean
  onManualLoad?: () => void
  loadingEarlier: boolean
  /** Joins the page already in flight, if any. */
  loadEarlier: () => Promise<NativeChatOlderPageResult>
}): NativeChatOlderHistoryAutoload {
  const [sentinel, setSentinel] = useState<HTMLElement | null>(null)
  // A swapped transcript must not inherit another history’s failure.
  const [failedHistoryKey, setFailedHistoryKey] = useState<string | null>(null)
  const [readFailedHistoryKey, setReadFailedHistoryKey] = useState<string | null>(null)
  const [pageRevision, setPageRevision] = useState(0)
  const [fill, setFill] = useState({ key: historyKey, needed: false, pages: 0, readyThrough: 0 })
  const fillPages = useRef(0)
  const fillEpoch = useRef(0)
  useLayoutEffect(() => {
    fillEpoch.current += 1
    fillPages.current = 0
    const root = scrollRef.current
    const content = contentRef.current
    const measure = (): void => {
      const needed =
        isVisible && hasMeasurableViewport(root) && root.scrollHeight <= root.clientHeight + 1
      setFill((previous) =>
        previous.key === historyKey &&
        previous.needed === needed &&
        previous.pages === fillPages.current
          ? previous
          : {
              key: historyKey,
              needed,
              pages: fillPages.current,
              readyThrough:
                previous.key === historyKey && previous.pages === fillPages.current
                  ? previous.readyThrough
                  : 0
            }
      )
    }
    measure()
    if (!isVisible || !hasMore || !root || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    if (content) {
      observer.observe(content)
      if (content.parentElement && content.parentElement !== root) {
        observer.observe(content.parentElement, { box: 'border-box' })
      }
    }
    return () => {
      fillEpoch.current += 1
      observer.disconnect()
    }
  }, [scrollRef, contentRef, isVisible, hasMore, historyKey])
  // A result for a history that's no longer shown must not touch the current one's state.
  const currentKey = useRef(historyKey)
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
  const fillSparseTail =
    fill.key === historyKey && fill.needed && fill.pages < NATIVE_CHAT_HISTORY_JUMP_MAX_PAGES
  const isAutoLoadEnabled =
    (autoLoad || fillSparseTail) && canObserve && failedHistoryKey !== historyKey
  const yieldSparseFill =
    !autoLoad && fill.pages - fill.readyThrough >= NATIVE_CHAT_RESTORE_MAX_PAGES
  const shouldObserve =
    isAutoLoadEnabled && isVisible && hasMore && !loadingEarlier && !yieldSparseFill
  useEffect(() => {
    if (!isAutoLoadEnabled || !isVisible || !hasMore || loadingEarlier || !yieldSparseFill) {
      return
    }
    const epoch = fillEpoch.current
    return scheduleAfterInputQuiet(
      () =>
        setFill((previous) =>
          epoch === fillEpoch.current && previous.key === historyKey
            ? { ...previous, readyThrough: fill.pages }
            : previous
        ),
      { delayMs: 100, quietMs: 100, idleTimeoutMs: 500, maxWaitMs: 1000 }
    )
  }, [
    isAutoLoadEnabled,
    isVisible,
    hasMore,
    loadingEarlier,
    yieldSparseFill,
    fill.pages,
    historyKey
  ])

  // Let the lane own in-flight state so abandoned reads cannot strand a latch; stop on no progress to prevent endless observer reloads.
  const loadRecorded = (): Promise<NativeChatOlderPageResult> => {
    const key = historyKey
    // Cleared now too: a read can settle before the render that commits its loading state.
    setReadFailedHistoryKey(null)
    return loadEarlier().then((result) => {
      if (key === currentKey.current && result === 'applied') {
        setPageRevision((revision) => revision + 1)
      }
      // Any caller's failure stops auto-load too, so the row shows the error instead of retrying.
      if (key === currentKey.current && (result === 'failed' || result === 'unchanged')) {
        setFailedHistoryKey(key)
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
  const loadPageFromObserver = useEffectEvent(() => {
    if (!shouldObserve) {
      return
    }
    if (!autoLoad) {
      if (!fillSparseTail || fillPages.current >= NATIVE_CHAT_HISTORY_JUMP_MAX_PAGES) {
        return
      }
      fillPages.current += 1
      setFill((previous) => ({ ...previous, pages: fillPages.current }))
    }
    loadPage()
  })

  const loadEarlierManually = (): void => {
    onManualLoad?.()
    setFailedHistoryKey(null)
    setReadFailedHistoryKey(null)
    loadPage()
  }

  // Paging resets must recheck range even if loading never toggled.
  useEffect(() => {
    const root = scrollRef.current
    if (!shouldObserve || !sentinel || !root) {
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.at(-1)?.isIntersecting) {
          loadPageFromObserver()
        }
      },
      { root, rootMargin: `${NATIVE_CHAT_OLDER_HISTORY_PREFETCH_PX}px 0px 0px 0px` }
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [scrollRef, sentinel, shouldObserve, historyKey, pageRevision])

  return {
    sentinelRef: setSentinel,
    isAutoLoadEnabled,
    loadFailed: readFailedHistoryKey === historyKey,
    loadEarlierManually,
    loadEarlier: loadRecorded
  }
}
