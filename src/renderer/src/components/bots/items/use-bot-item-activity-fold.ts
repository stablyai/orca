import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { BotItemActivityEntry } from '../../../../../shared/bots/items/bot-item-activity'
import {
  normalizeBotItemInitialScrollPosition,
  resolveBotItemLastReplyView,
  type BotItemInitialScrollPosition,
  type BotItemScrollViewer
} from '../../../../../shared/bots/bot-item-scroll-position'
import { useBotTranscriptFollow } from '../chats/use-bot-transcript-follow'
import {
  useBotItemQuestionReveal,
  useScrollToInitialBotItemQuestion
} from './comments/bot-item-comment-reveal'
import type { BotItemViewRead } from './use-bot-item-view'
import type { Bot } from '../../../../../shared/bot-types'
import { BOT_ITEM_ACTIVITY_EXPAND_EVENT } from './activity/use-bot-item-activity-window'

/** Reads this device's saved initial scroll position for Bot Item Activity. */
export function useBotItemInitialScrollPosition(): BotItemInitialScrollPosition {
  const stored = useAppStoreKey('settings', (s) => s?.botItemInitialScrollPosition)
  return normalizeBotItemInitialScrollPosition(stored)
}

/** Wires tail-follow, initial scroll positioning, and question reveal for BotItemBody. */
export function useBotItemBodyScroll({
  itemCount,
  questionId,
  view,
  activityMounted,
  shareViewer,
  disableReaderAnchor
}: {
  itemCount: number
  questionId: string | undefined
  view: BotItemViewRead
  activityMounted: boolean
  shareViewer: Bot['shareViewer']
  disableReaderAnchor?: boolean
}) {
  const initialScrollPosition = useBotItemInitialScrollPosition()
  const readerMovedRef = useRef(false)
  const follow = useBotTranscriptFollow({
    itemCount,
    isWorking: false,
    isVisible: true,
    preserveReaderOnViewportResize: true,
    disableReaderAnchor,
    followOnOpen: initialScrollPosition === 'bottom'
  })
  const headerRef = useScrollToInitialBotItemQuestion(
    follow.scrollRef,
    questionId,
    view,
    activityMounted,
    follow.scrollMessageToTop,
    follow.scrollToTop,
    follow.jumpToLatest,
    initialScrollPosition,
    shareViewer,
    readerMovedRef
  )
  const questionReveal = useBotItemQuestionReveal(follow.scrollRef, follow.scrollMessageToTop)
  return {
    follow,
    headerRef,
    questionReveal,
    activityScrollProps: {
      initialScrollPosition,
      refreshed: view.refreshed,
      hasEarlier: view.hasEarlier,
      earlierFailed: view.earlierFailed,
      onLoadEarlier: view.loadEarlier,
      onExpandEarlier: follow.leaveEnd,
      onWindowDrawn: follow.repinIfFollowing,
      readerMovedRef
    }
  }
}

type DesktopActivityFoldVisit =
  | { kind: 'pending' }
  | {
      kind: 'open'
      expandBoundaryKey: string | null
      refreshed: boolean
      manual: boolean
    }
  | {
      kind: 'before-entry'
      boundaryKey: string
      expandBoundaryKey: string | null
      refreshed: boolean
    }

/** Latches the 'last-reply' fold once initial Activity loads and expands synchronously for quote reveals. */
export function useBotItemActivityFold({
  listRef,
  entries,
  initialScrollPosition,
  viewer,
  waitingLoading,
  refreshed,
  onExpandEarlier,
  readerMovedRef
}: {
  listRef: React.RefObject<HTMLDivElement | null>
  entries: readonly BotItemActivityEntry[]
  initialScrollPosition: BotItemInitialScrollPosition
  viewer: BotItemScrollViewer
  waitingLoading: boolean
  refreshed: boolean
  onExpandEarlier?: () => void
  readerMovedRef?: React.RefObject<boolean>
}) {
  const [foldVisit, setFoldVisit] = useState<DesktopActivityFoldVisit>({ kind: 'pending' })
  const lastReplyView = resolveBotItemLastReplyView(entries, initialScrollPosition, viewer)

  let nextFold: DesktopActivityFoldVisit = foldVisit
  if (initialScrollPosition === 'last-reply') {
    const canLatch = entries.length > 0 && !waitingLoading
    if (foldVisit.kind === 'pending' && canLatch) {
      const boundaryEntry = entries[lastReplyView.foldCutIndex]
      const expandEntry =
        lastReplyView.expandFromIndex !== null ? entries[lastReplyView.expandFromIndex] : undefined
      const expandBoundaryKey = expandEntry?.key ?? null
      nextFold =
        lastReplyView.foldCutIndex > 0 && boundaryEntry
          ? {
              kind: 'before-entry',
              boundaryKey: boundaryEntry.key,
              expandBoundaryKey,
              refreshed
            }
          : { kind: 'open', expandBoundaryKey, refreshed, manual: false }
    }
  } else if (foldVisit.kind !== 'pending') {
    nextFold = { kind: 'pending' }
  }
  if (nextFold !== foldVisit) {
    setFoldVisit(nextFold)
  }

  useLayoutEffect(() => {
    if (initialScrollPosition !== 'last-reply') {
      return
    }
    const canLatch = entries.length > 0 && !waitingLoading
    const needsFreshUpdate =
      canLatch &&
      foldVisit.kind !== 'pending' &&
      !foldVisit.refreshed &&
      !(foldVisit.kind === 'open' && foldVisit.manual) &&
      refreshed &&
      !readerMovedRef?.current
    if (!needsFreshUpdate) {
      return
    }
    const boundaryEntry = entries[lastReplyView.foldCutIndex]
    const expandEntry =
      lastReplyView.expandFromIndex !== null ? entries[lastReplyView.expandFromIndex] : undefined
    const expandBoundaryKey = expandEntry?.key ?? null
    setFoldVisit(
      lastReplyView.foldCutIndex > 0 && boundaryEntry
        ? {
            kind: 'before-entry',
            boundaryKey: boundaryEntry.key,
            expandBoundaryKey,
            refreshed: true
          }
        : { kind: 'open', expandBoundaryKey, refreshed: true, manual: false }
    )
  }, [
    initialScrollPosition,
    entries,
    waitingLoading,
    foldVisit,
    refreshed,
    readerMovedRef,
    lastReplyView.foldCutIndex,
    lastReplyView.expandFromIndex
  ])

  const boundaryIndex =
    initialScrollPosition === 'last-reply' && nextFold.kind === 'before-entry'
      ? entries.findIndex((entry) => entry.key === nextFold.boundaryKey)
      : -1
  const earlierFolded =
    initialScrollPosition === 'last-reply' && nextFold.kind === 'before-entry' && boundaryIndex > 0
  const earlier = earlierFolded ? entries.slice(0, boundaryIndex) : []
  const shownEntries = earlierFolded ? entries.slice(boundaryIndex) : entries
  const expandFromIndex = (() => {
    if (initialScrollPosition !== 'last-reply') {
      return null
    }
    if (nextFold.kind === 'open' || nextFold.kind === 'before-entry') {
      if (nextFold.expandBoundaryKey === null) {
        return lastReplyView.expandFromIndex
      }
      return Math.max(
        entries.findIndex((entry) => entry.key === nextFold.expandBoundaryKey),
        0
      )
    }
    return lastReplyView.expandFromIndex
  })()
  const shownIndexOffset = earlierFolded ? boundaryIndex : 0
  const initialAnchorIndex =
    initialScrollPosition === 'last-reply'
      ? earlierFolded
        ? 0
        : lastReplyView.scrollTarget.kind === 'top'
          ? 0
          : lastReplyView.scrollTarget.kind === 'entry'
            ? lastReplyView.scrollTarget.index
            : undefined
      : undefined

  const earlierCommentIdsRef = useRef<Set<string>>(new Set())
  const onExpandEarlierRef = useRef(onExpandEarlier)
  useLayoutEffect(() => {
    earlierCommentIdsRef.current = new Set(
      earlier.flatMap((entry) => (entry.kind === 'comment' ? [entry.event.id] : []))
    )
    onExpandEarlierRef.current = onExpandEarlier
  })
  const expandEarlier = useCallback(() => {
    onExpandEarlierRef.current?.()
    setFoldVisit((prev) => ({
      kind: 'open',
      expandBoundaryKey: prev.kind === 'pending' ? null : prev.expandBoundaryKey,
      refreshed: true,
      manual: true
    }))
  }, [])
  useLayoutEffect(() => {
    const node = listRef.current
    if (!node) {
      return
    }
    const onExpand = (event: Event): void => {
      const eventId = (event as CustomEvent<{ eventId?: string }>).detail?.eventId
      if (!eventId || !earlierCommentIdsRef.current.has(eventId)) {
        return
      }
      onExpandEarlierRef.current?.()
      flushSync(() =>
        setFoldVisit((prev) => ({
          kind: 'open',
          expandBoundaryKey: prev.kind === 'pending' ? null : prev.expandBoundaryKey,
          refreshed: true,
          manual: true
        }))
      )
    }
    node.addEventListener(BOT_ITEM_ACTIVITY_EXPAND_EVENT, onExpand)
    return () => node.removeEventListener(BOT_ITEM_ACTIVITY_EXPAND_EVENT, onExpand)
  }, [listRef])

  return {
    earlierFolded,
    earlierCount: earlier.length,
    shownEntries,
    shownIndexOffset,
    expandFromIndex,
    initialAnchorIndex,
    expandEarlier
  }
}
