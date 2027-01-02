import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Platform } from 'react-native'
import type { BotItem } from '../../../../src/shared/bots/items/bot-items'
import { foldHoldMs } from '../../components/list/section-fold'
import {
  isAtTail,
  useMobileNativeChatTailFollow,
  type MobileNativeChatTailFollow,
  type MobileScrollTailMetrics
} from '../../session/native-chat/transcript/viewport/use-mobile-native-chat-tail-follow'
import type { BotItemMovedRow } from './use-bot-item-earlier-place'

/** What the page's ScrollView gives the follow. */
export type BotItemActivityScrollView = {
  scrollTo: (options: { y: number; animated: boolean }) => void
  scrollToEnd: (options: { animated: boolean }) => void
  measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => void
  getScrollableNode: () => unknown
}

/** A centring scroll on its way: the item it belongs to, where it is headed, and the last place it reached. */
type CentringScroll = { scope: string; target: number; at: number }

/** Orca's centring scroll lands, moves on toward its target, or was overtaken by the reader. */
function centringStep(centring: CentringScroll, y: number, max: number) {
  const target = Math.min(centring.target, max)
  if (Math.abs(y - target) <= 1) {
    return 'landed'
  }
  const toward = Math.sign(target - centring.at)
  return (y - centring.at) * toward < 0 || (y - target) * toward > 0 ? 'reader' : 'moving'
}

/** Desktop's item follow: opens at the end of the activity, follows it there, holds a place scrolled up.
 *  `fromTop`: it opens on the item itself instead, and follows once the reader goes down. */
export function useBotItemActivityFollow(args: {
  scopeKey: string
  hasItems: boolean
  fromTop: boolean
  onAtEnd?: () => void
}) {
  const { scopeKey } = args
  const tail = useMobileNativeChatTailFollow(args)
  const onAtEndRef = useRef(args.onAtEnd)
  useLayoutEffect(() => {
    onAtEndRef.current = args.onAtEnd
  })
  const openAt = useRef(args.fromTop ? tail.releaseFollow : tail.pinToTail)
  // Before paint, so a page that is whole as it opens never shows its top first.
  useLayoutEffect(() => openAt.current(), [])
  const scroll = useRef<BotItemActivityScrollView | null>(null)
  const offset = useRef(0)
  const viewHeight = useRef(0)
  const contentHeight = useRef(0)
  // Where a centring scroll is headed: until it lands there, its scroll events are Orca's, not the reader's.
  const centring = useRef<CentringScroll | null>(null)
  // The answer card is folding away: the page keeps its place meanwhile, then lands at the end.
  const landing = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stopLanding = useCallback(() => {
    clearTimeout(landing.current ?? undefined)
    landing.current = null
  }, [])
  const attach = tail.listProps.ref
  const ref = useCallback(
    (view: BotItemActivityScrollView | null) => {
      scroll.current = view
      attach(
        view
          ? {
              scrollToEnd: (options) => view.scrollToEnd(options),
              scrollToOffset: ({ offset: y, animated }) => view.scrollTo({ y, animated })
            }
          : null
      )
    },
    [attach]
  )
  const record = tail.recordScrollMetrics
  const onEndDistance = tail.pageListProps.onEndDistance
  const report = useCallback(
    (metrics: MobileScrollTailMetrics, byReader: boolean) => {
      if (landing.current !== null) {
        return
      }
      if (isAtTail(metrics)) {
        onAtEndRef.current?.()
      }
      if (Platform.OS !== 'web') {
        record(metrics)
        return
      }
      // Web sends no drag events; Orca's own scrolls land at the end, so a scroll elsewhere is the reader's.
      const { contentOffset, contentSize, layoutMeasurement } = metrics
      onEndDistance(contentSize.height - (contentOffset.y + layoutMeasurement.height), byReader)
    },
    [record, onEndDistance]
  )
  const onScroll = useCallback(
    (event: { nativeEvent: MobileScrollTailMetrics }) => {
      const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent
      // A sent comment grows the page and shrinks its box: a scroll event told after that isn't the reader's.
      const resized =
        contentSize.height !== contentHeight.current ||
        layoutMeasurement.height !== viewHeight.current
      const fromEnd = contentSize.height - (contentOffset.y + layoutMeasurement.height)
      const wentUp = contentOffset.y < offset.current - 1 && fromEnd > 1
      offset.current = contentOffset.y
      viewHeight.current = layoutMeasurement.height
      contentHeight.current = contentSize.height
      const own = centring.current?.scope === scopeKey ? centring.current : null
      const step = own
        ? centringStep(
            own,
            contentOffset.y,
            Math.max(0, contentSize.height - layoutMeasurement.height)
          )
        : 'reader'
      if (own && step === 'moving') {
        own.at = contentOffset.y
      } else {
        centring.current = null
      }
      // The fold moves the page up too, but only as far as its end.
      const leaves = landing.current !== null && step === 'reader' && wentUp
      if (leaves) {
        stopLanding()
      }
      report(event.nativeEvent, leaves || (step === 'reader' && !resized))
    },
    [report, scopeKey, stopLanding]
  )
  const pin = tail.pinToTailAfterContentResize
  const recheckEnd = useCallback(() => {
    if (viewHeight.current > 0 && contentHeight.current > 0) {
      report(
        {
          contentOffset: { y: offset.current },
          contentSize: { height: contentHeight.current },
          layoutMeasurement: { height: viewHeight.current }
        },
        false
      )
    }
  }, [report])
  // Growth and a resized view (the keyboard) send no scroll event, so this rechecks the end, as
  // desktop's transcript resize does; a reader left above it then sees Scroll to latest.
  const onContentSizeChange = useCallback(
    (width: number, height: number) => {
      contentHeight.current = height
      if (landing.current === null) {
        pin(width, height)
      }
      recheckEnd()
    },
    [pin, recheckEnd]
  )
  const isFollowing = tail.pageListProps.isFollowing
  /** Follows what the reader saw down, before paint. The browser does this itself only when the page is
   *  scrolled and what it holds on to stays, so this sets the whole offset rather than adding to it. */
  const onEarlierShown = useCallback(
    (activity: HTMLElement, rows: readonly BotItemMovedRow[]) => {
      const node = scroll.current?.getScrollableNode()
      // A scroll to a question on its way keeps its own target.
      if (isFollowing() || centring.current || !(node instanceof HTMLElement)) {
        return
      }
      // The Activity's start in the view the reader had, before any anchoring by the browser.
      const start =
        activity.getBoundingClientRect().top -
        node.getBoundingClientRect().top +
        node.scrollTop -
        offset.current
      const lastSeen = rows.findLastIndex(({ from }) => start + from < node.clientHeight)
      // A worker line keeps its own time, so older entries can land below it; all go above the first other
      // row. No image loads above that row, so only they moved it.
      const firstOther = rows.findIndex(({ worker }) => !worker)
      const row = rows[firstOther === -1 ? lastSeen : Math.min(firstOther, lastSeen)]
      const added = row ? row.to - row.from : 0
      if (added === 0) {
        return
      }
      const max = Math.max(0, node.scrollHeight - node.clientHeight)
      offset.current = Math.min(Math.max(0, offset.current + added), max)
      scroll.current?.scrollTo({ y: offset.current, animated: false })
    },
    [isFollowing]
  )
  const pinOnLayout = tail.pinToTail
  const onLayout = useCallback(
    (event: { nativeEvent: { layout: { height: number } } }) => {
      viewHeight.current = event.nativeEvent.layout.height
      if (landing.current === null) {
        pinOnLayout()
      }
      recheckEnd()
    },
    [pinOnLayout, recheckEnd]
  )
  const { releaseFollow, beginUserScroll } = tail
  const release = useCallback(() => {
    stopLanding()
    releaseFollow()
  }, [stopLanding, releaseFollow])
  const beginDrag = useCallback(() => {
    stopLanding()
    beginUserScroll()
  }, [stopLanding, beginUserScroll])
  /** A span measured in the window to the middle of the view, as the desktop centres a question. */
  const center = useCallback(
    (y: number, height: number, animated: boolean) => {
      release()
      scroll.current?.measureInWindow((_x, top, _width, view) => {
        const at = Math.max(0, offset.current + y - top - (view - height) / 2)
        const max = Math.max(0, contentHeight.current - viewHeight.current)
        // A scroll to where the view already is sends no event to clear the mark.
        centring.current =
          Math.abs(Math.min(at, max) - offset.current) > 1
            ? { scope: scopeKey, target: at, at: offset.current }
            : null
        scroll.current?.scrollTo({ y: at, animated })
      })
    },
    [release, scopeKey]
  )
  const followTail = tail.jumpToTail
  const jumpToTail = useCallback(() => {
    centring.current = null
    followTail()
  }, [followTail])
  const landAtTail = useCallback(() => {
    stopLanding()
    landing.current = setTimeout(() => {
      landing.current = null
      jumpToTail()
    }, foldHoldMs(false))
  }, [jumpToTail, stopLanding])
  useEffect(() => stopLanding, [scopeKey, stopLanding])
  return {
    tail: { ...tail, releaseFollow: release, beginUserScroll: beginDrag },
    ref,
    onScroll,
    onContentSizeChange,
    onEarlierShown,
    onLayout,
    center,
    jumpToTail,
    landAtTail
  }
}

const EMPTY_ASK_IDS: ReadonlySet<string> = new Set()

/** Ask ids answered during this visit to `scopeKey`, kept expanded until the reader leaves. */
export function useBotItemAnsweredThisVisit(scopeKey: string) {
  const [visit, setVisit] = useState<{ scope: string; ids: ReadonlySet<string> }>(() => ({
    scope: scopeKey,
    ids: EMPTY_ASK_IDS
  }))
  const ids = visit.scope === scopeKey ? visit.ids : EMPTY_ASK_IDS
  const mark = useCallback(
    (askId: string) => {
      setVisit((prev) => {
        const current = prev.scope === scopeKey ? prev.ids : EMPTY_ASK_IDS
        return current.has(askId) ? prev : { scope: scopeKey, ids: new Set(current).add(askId) }
      })
    },
    [scopeKey]
  )
  return { ids, mark }
}

/** Marks the loaded item read when following, or once on initial open with an active ask. */
export function useBotItemReadMark(
  view: { item: BotItem | null; fromRow: boolean },
  hasOpenAsk: boolean,
  tail: Pick<MobileNativeChatTailFollow, 'readerAway' | 'pageListProps'>,
  isNew: (item: BotItem) => boolean,
  onRead: (item: BotItem) => void
): void {
  const loadedItem = view.item && !view.fromRow ? view.item : null
  const loadedUnread = loadedItem && isNew(loadedItem) ? loadedItem : null
  const initialOpenSettledRef = useRef(false)
  const {
    readerAway,
    pageListProps: { isFollowing }
  } = tail
  useEffect(() => {
    if (!loadedItem) {
      return
    }
    const initialOpen = !initialOpenSettledRef.current
    initialOpenSettledRef.current = true
    if (loadedUnread && ((!readerAway && isFollowing()) || (initialOpen && hasOpenAsk))) {
      onRead(loadedUnread)
    }
  }, [loadedItem, loadedUnread, hasOpenAsk, readerAway, isFollowing, onRead])
}
