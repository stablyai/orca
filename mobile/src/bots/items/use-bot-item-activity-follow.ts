import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Platform } from 'react-native'
import {
  useMobileNativeChatTailFollow,
  type MobileScrollTailMetrics
} from '../../session/native-chat/transcript/viewport/use-mobile-native-chat-tail-follow'

/** What the page's ScrollView gives the follow. */
export type BotItemActivityScrollView = {
  scrollTo: (options: { y: number; animated: boolean }) => void
  scrollToEnd: (options: { animated: boolean }) => void
  measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => void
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

/** Desktop's item follow: opens at the end of the activity, follows it there, holds a place scrolled up. */
export function useBotItemActivityFollow(args: {
  scopeKey: string
  hasItems: boolean
  /** False while opening at a custom initial target (e.g. after last reply) so initial layout does not pin to tail. */
  followOnOpen?: boolean
}) {
  const { scopeKey, followOnOpen = true } = args
  const tail = useMobileNativeChatTailFollow(args)
  const scroll = useRef<BotItemActivityScrollView | null>(null)
  const offset = useRef(0)
  const viewHeight = useRef(0)
  const contentHeight = useRef(0)
  const userScrolledScope = useRef<string | null>(null)
  // Where a centring or initial alignment scroll is headed: until it lands there, its scroll events are Orca's.
  const centring = useRef<CentringScroll | null>(null)
  const release = tail.releaseFollow
  useLayoutEffect(() => {
    if (!followOnOpen) {
      release()
    }
  }, [scopeKey, followOnOpen, release])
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
      report(event.nativeEvent, step === 'reader')
    },
    [report, scopeKey]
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
      pin(width, height)
      recheckEnd()
    },
    [pin, recheckEnd]
  )
  const pinOnLayout = tail.pinToTail
  const onLayout = useCallback(
    (event: { nativeEvent: { layout: { height: number } } }) => {
      viewHeight.current = event.nativeEvent.layout.height
      pinOnLayout()
      recheckEnd()
    },
    [pinOnLayout, recheckEnd]
  )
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
  /** Aligns a span measured in the window to the top of the view (with a small inset). */
  const alignToTop = useCallback(
    (y: number, animated: boolean) => {
      release()
      scroll.current?.measureInWindow((_x, top) => {
        const at = Math.max(0, offset.current + y - top - 8)
        const max = Math.max(0, contentHeight.current - viewHeight.current)
        centring.current =
          Math.abs(Math.min(at, max) - offset.current) > 1
            ? { scope: scopeKey, target: at, at: offset.current }
            : null
        scroll.current?.scrollTo({ y: at, animated })
      })
    },
    [release, scopeKey]
  )
  const scrollToTop = useCallback(
    (animated: boolean) => {
      release()
      centring.current =
        offset.current > 1 ? { scope: scopeKey, target: 0, at: offset.current } : null
      scroll.current?.scrollTo({ y: 0, animated })
    },
    [release, scopeKey]
  )
  const followTail = tail.jumpToTail
  const jumpToTail = useCallback(() => {
    centring.current = null
    followTail()
  }, [followTail])
  const startUserScroll = tail.beginUserScroll
  const beginUserScroll = useCallback(() => {
    userScrolledScope.current = scopeKey
    startUserScroll()
  }, [scopeKey, startUserScroll])
  const applyInitialScroll = useCallback(
    (instruction: { kind: 'bottom' } | { kind: 'top' } | { kind: 'entry'; y: number }) => {
      if (userScrolledScope.current === scopeKey) {
        return
      }
      if (instruction.kind === 'bottom') {
        jumpToTail()
      } else if (instruction.kind === 'top') {
        scrollToTop(false)
      } else {
        alignToTop(instruction.y, false)
      }
    },
    [scopeKey, jumpToTail, scrollToTop, alignToTop]
  )
  return {
    tail,
    ref,
    onScroll,
    onContentSizeChange,
    onLayout,
    center,
    alignToTop,
    scrollToTop,
    beginUserScroll,
    applyInitialScroll,
    jumpToTail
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
