/* eslint-disable max-lines -- Why: the page list integrates pinch zoom anchoring and WKWebView page-zoom guarding beside row scrolling. */
import type { MobileNativeChatItemJump } from './use-mobile-native-chat-item-navigation'
import { useMobileNativeChatPageItemJump } from './use-mobile-native-chat-page-item-jump'
import {
  Fragment,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type Ref
} from 'react'
import type {
  NativeScrollEvent,
  NativeSyntheticEvent,
  StyleProp,
  ViewStyle,
  ScrollViewInstance
} from 'react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { MobileNativeChatRowKeys } from '../projection/mobile-native-chat-row-keys'
import { MobileNativeChatPageScroll } from './MobileNativeChatPageScroll'
import type { MobileNativeChatPinchAnchor } from './mobile-native-chat-pinch-anchor'
import { guardMobileNativeChatAgainstPageZoom } from './mobile-native-chat-page-zoom-guard'
import {
  mobileNativeChatRowBoxProps,
  type MobileNativeChatScrollNode
} from './mobile-native-chat-reading-place'
import * as chatWindow from './mobile-native-chat-windowing'
import type { MobileNativeChatListHandle } from './use-mobile-native-chat-tail-follow'
import type { MobileNativeChatScrollRoots } from './mobile-native-chat-scroll-roots'
import { scrollWritesStopMomentum } from './mobile-native-chat-scroll-motion'
import type { MobileNativeChatScrollEventTarget } from './mobile-native-chat-scroll-gesture'
import {
  savedMobileNativeChatDrawn,
  useMobileNativeChatPlaceKeeper,
  type MobileNativeChatDrawn
} from './use-mobile-native-chat-place-keeper'
import {
  MobileNativeChatGrowthHoldContext,
  resolveHeldRowDisclosure,
  resolveMobileNativeChatHeldRows,
  sameMobileNativeChatCommit,
  type MobileNativeChatCommitStamp,
  type MobileNativeChatHeldSnap
} from './mobile-native-chat-growth-hold'
import { useMobileNativeChatScrollHold } from './use-mobile-native-chat-scroll-hold'

type Row = { item: NativeChatMessage; index: number }
type Scroller = MobileNativeChatScrollNode & MobileNativeChatScrollEventTarget
// RN 0.88 types these handles as native tags; on web they are the DOM nodes this list observes.
const isScroller = (node: unknown): node is Scroller =>
  typeof node === 'object' && node !== null && 'addEventListener' in node
// Freeze renderItem too: grouping/turn context changes a row even if its message is unchanged.
type Held = MobileNativeChatHeldSnap<
  (row: Row) => ReactElement,
  chatWindow.ResolveRowDisclosure,
  ReactElement | null
>

type Props = {
  itemJump?: MobileNativeChatItemJump
  roots?: MobileNativeChatScrollRoots
  ref: Ref<MobileNativeChatListHandle>
  isFollowing: () => boolean
  onEndDistance: (fromEnd: number, byReader: boolean) => void
  /** The reader is back where they left `scope`, away from its tail. */
  onPlaceRestored: (scope: string) => void
  rows: readonly NativeChatMessage[]
  rowKeys: Pick<MobileNativeChatRowKeys, 'scope' | 'keyOf' | 'current' | 'placement'>
  renderItem: (row: Row) => ReactElement
  runs?: ReadonlyMap<number, readonly NativeChatMessage[]>
  resolveRow?: chatWindow.ResolveRowDisclosure
  // Regrouping changes layout, so preserve the reading place through the update.
  layoutKey: string
  contentContainerStyle: StyleProp<ViewStyle>
  header: ReactElement | null
  footer: ReactElement | null
  emptyStateView: ReactElement | null
  onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
  onNearTop?: () => void
  pinchAnchor?: MobileNativeChatPinchAnchor
}

// End anchoring preserves position when history prepends; restore after below-reader changes only at rest or on regroup.
export function MobileNativeChatPageList({
  ref,
  itemJump,
  roots,
  isFollowing,
  onEndDistance,
  onPlaceRestored,
  rows: liveRows,
  rowKeys,
  renderItem,
  runs,
  resolveRow,
  layoutKey,
  contentContainerStyle,
  header,
  footer: liveFooter,
  emptyStateView,
  onScroll,
  onNearTop,
  pinchAnchor
}: Props): ReactElement {
  const scroll = useRef<ScrollViewInstance>(null)
  const rowsBoxRef = useRef<HTMLDivElement | null>(null)
  const scroller = useCallback((): Scroller | null => {
    const node: unknown = scroll.current?.getScrollableNode()
    return isScroller(node) ? node : null
  }, [])
  const rowBox = useCallback((): ReturnType<MobileNativeChatScrollNode['querySelector']> => {
    const el = rowsBoxRef.current
    return el?.isConnected ? el : null
  }, [])

  // Hold below-reader growth during a fling: correcting scroll mid-fling stops iOS momentum. Keep the hold in a ref to avoid a render until release.
  const [releaseTick, release] = useState(0)
  const redraw = useCallback(() => release((n) => n + 1), [])
  const liveSnap: Held = { rows: liveRows, footer: liveFooter, renderItem, resolveRow, layoutKey }
  const readerScrolledAt = useRef(0)
  const [stepGate] = useState(chatWindow.createWindowStepGate)
  const onSettledRef = useRef<(s: Scroller) => void>(() => {})
  const onHoldDispose = useCallback(() => stepGate.reset(), [stepGate])
  const { heldRef, held, touching, growth, resting, hold, unhold } = useMobileNativeChatScrollHold({
    liveSnap,
    layoutKey,
    scroller,
    isFollowing,
    readerScrolledAt,
    redraw,
    onSettled: useCallback((s: Scroller) => onSettledRef.current(s), []),
    onDispose: onHoldDispose
  })
  const heldRows = held?.rows
  const { rows, heldFrom, heldAt } = useMemo(
    () => resolveMobileNativeChatHeldRows(heldRows, liveRows, rowKeys.keyOf, runs),
    [heldRows, liveRows, rowKeys.keyOf, runs]
  )
  const keys = useMemo(() => rows.map(rowKeys.keyOf), [rows, rowKeys.keyOf])
  const indexOf = useMemo(() => new Map(keys.map((key, at) => [key, at])), [keys])
  const n = keys.length
  const [drawn, setDrawn] = useState<MobileNativeChatDrawn>(() =>
    chatWindow.initialMobileNativeChatDrawn(rowKeys.scope)
  )
  const kept = drawn.scope === rowKeys.scope ? drawn : savedMobileNativeChatDrawn(rowKeys.scope)
  const opening = Math.max(0, n - chatWindow.FIRST_ROWS)
  const { first, last } = chatWindow.resolveMobileNativeChatWindow(
    n,
    opening,
    kept,
    indexOf,
    rowKeys,
    itemJump?.rowKey
  )
  const rowHeightsRef = useRef<chatWindow.RowHeightsState | null>(null)
  const rowHeights = chatWindow.syncRowHeights(rowHeightsRef, rowKeys.scope, layoutKey)
  const resolve = useMemo(
    () => resolveHeldRowDisclosure(held, resolveRow, heldFrom, heldAt),
    [held, resolveRow, heldFrom, heldAt]
  )
  const bottomSpacerHeight = chatWindow.sumBottomSpacerHeight(keys, rows, last, rowHeights, resolve)
  const own = useRef<number | null>(null)
  const scrollMotion = useRef<chatWindow.ScrollMotion>({ scope: '', top: 0, dir: 'idle', width: 0 })
  chatWindow.syncScrollMotion(scrollMotion.current, rowKeys.scope)
  const ask = useRef(onNearTop)
  // Read latest committed geometry from event handlers between renders.
  const { heights } = rowHeights
  const commit = { first, last, opening, n, rows, keys, indexOf, layoutKey, rowKeys, heights }
  const latest = useRef({ ...commit, rowHeights, resolveRow: resolve })
  useLayoutEffect(() => {
    latest.current = { ...commit, rowHeights, resolveRow: resolve }
    ask.current = onNearTop
  })

  const write = useCallback((s: MobileNativeChatScrollNode, to: number) => {
    const top = Math.min(0, Math.max(to, s.clientHeight - s.scrollHeight))
    if (Math.abs(top - s.scrollTop) >= 0.5) {
      s.scrollTop = top
      own.current = s.scrollTop
    }
  }, [])

  const { notePlace, keepPlace, forgetPlace } = useMobileNativeChatPlaceKeeper({
    latest,
    roots,
    isFollowing,
    resting,
    write,
    setDrawn,
    onEndDistance,
    onPlaceRestored
  })

  const drawAndFetch = useCallback(
    (s: Scroller, freshTail = false, fromLayout = false) => {
      const cur = latest.current
      const box = rowBox()
      const step = chatWindow.stepMobileNativeChatWindow(
        s,
        cur,
        freshTail || isFollowing(),
        scrollMotion.current.dir,
        resting(),
        !scrollWritesStopMomentum(),
        box
      )
      if (step.nextFirst !== cur.first || step.nextLast !== cur.last) {
        if (stepGate.allow(fromLayout, redraw, step.canYield)) {
          setDrawn(
            chatWindow.drawnStateFor(cur.rowKeys.scope, cur.keys, step.nextFirst, step.nextLast)
          )
        }
      } else {
        stepGate.reset()
      }
      if (step.shouldFetchOlder) {
        ask.current?.()
      }
    },
    [isFollowing, redraw, resting, rowBox, stepGate]
  )

  useLayoutEffect(() => {
    onSettledRef.current = (s: Scroller) => {
      if (latest.current.last < latest.current.n) {
        drawAndFetch(s)
      }
    }
  }, [drawAndFetch])

  useImperativeHandle(
    ref,
    () => ({
      scrollToEnd: () => {
        setDrawn((was) => chatWindow.resetDrawnToTail(was, latest.current.rowKeys.scope))
        const s = scroller()
        if (s) {
          write(s, 0)
        }
        if (!touching.current && isFollowing()) {
          unhold()
        }
      },
      scrollToOffset: ({ offset }) => {
        const s = scroller()
        if (s) {
          write(s, offset - (s.scrollHeight - s.clientHeight))
        }
      }
    }),
    [isFollowing, scroller, unhold, write]
  )

  useMobileNativeChatPageItemJump({
    itemJump,
    scroller,
    forgetPlace,
    first,
    keepDrawn: (at) => setDrawn(chatWindow.drawnStateFor(rowKeys.scope, keys, at, last)),
    write
  })

  const heldRenderItem = held?.renderItem
  const liveRenderInWindow = heldRenderItem && first >= heldFrom ? null : renderItem
  const drawnBounds = useRef<{ h?: string; s: number }>({ s: bottomSpacerHeight })
  const committedListRef = useRef<MobileNativeChatCommitStamp<
    ReactElement | null,
    ((row: Row) => ReactElement) | null
  > | null>(null)
  const activeFooter = held ? held.footer : liveFooter
  const stamp: MobileNativeChatCommitStamp<
    ReactElement | null,
    ((row: Row) => ReactElement) | null
  > = {
    scope: rowKeys.scope,
    layoutKey,
    rows,
    first,
    last,
    bottomSpacerHeight,
    footer: activeFooter,
    header,
    liveRender: liveRenderInWindow,
    releaseTick
  }
  useLayoutEffect(
    () => () => {
      committedListRef.current = null
    },
    []
  )
  useEffect(() => {
    pinchAnchor?.bindScroller(scroller)
    const unguard = guardMobileNativeChatAgainstPageZoom(scroller())
    return () => {
      unguard()
      pinchAnchor?.bindScroller(null)
    }
  }, [pinchAnchor, scroller])

  const laidOut = useRef(layoutKey)
  useLayoutEffect(() => {
    const s = scroller()
    if (!s) {
      return
    }
    const unchanged = sameMobileNativeChatCommit(committedListRef.current, stamp)
    committedListRef.current = stamp
    if (unchanged && heldRef.current !== null) {
      return
    }
    // A pinch's mark is read as its size draws, before any place is read.
    const pinched = laidOut.current === layoutKey ? null : (pinchAnchor?.settle() ?? null)
    laidOut.current = layoutKey
    // Chromium keeps a touch scroll's offset from the top, so rows drawn or cut above would carry the reader with them; a write hands the scroll the end-anchored offset.
    if (keys[first] !== drawnBounds.current.h) {
      drawnBounds.current.h = keys[first]
      if (!resting() && !scrollWritesStopMomentum()) {
        const top = s.scrollTop
        s.scrollTop = top - 1
        write(s, top)
      }
    }
    // Track bottom-spacer shrink (not `last` index) so history prepends do not look like below-viewport mounts.
    const tailMounted = bottomSpacerHeight < drawnBounds.current.s
    drawnBounds.current.s = bottomSpacerHeight
    const freshTail = keepPlace(s, tailMounted && !scrollWritesStopMomentum())
    // Off the tail, the text under the fingers stays put through the rewrap.
    const drift = pinched && !isFollowing() ? pinched() : 0
    if (Math.abs(drift) >= 0.5) {
      write(s, s.scrollTop + drift)
      notePlace(s)
    }
    drawAndFetch(s, freshTail, true)
  })

  // Content and viewport resizes (e.g. the composer growing) bypass commits; restore nested scroll boxes first.
  useEffect(() => {
    const s = scroller()
    if (!s) {
      return
    }
    return chatWindow.observeMobileNativeChatResize(
      scroll.current?.getScrollableNode(),
      scroll.current?.getInnerViewNode(),
      roots,
      (width) => chatWindow.syncViewportWidth(scrollMotion.current, width, latest.current, redraw),
      () => drawAndFetch(s, keepPlace(s))
    )
  }, [scroller, roots, keepPlace, drawAndFetch, redraw])

  const scrolled = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      onScroll(event)
      const s = scroller()
      if (!s) {
        return
      }
      const byReader = own.current === null || Math.abs(s.scrollTop - own.current) >= 1
      // RN Web repeats the last scroll event 100 ms after scrolling stops; keep our write so that repeat is ours too.
      if (byReader) {
        own.current = null
        readerScrolledAt.current = Date.now()
      }
      chatWindow.trackScrollMotion(scrollMotion.current, s.scrollTop, byReader)
      onEndDistance(Math.max(0, -s.scrollTop), byReader)
      if (isFollowing() && !touching.current) {
        unhold()
      } else if (byReader) {
        hold()
      }
      if (byReader) {
        notePlace(s, rowBox())
      }
      drawAndFetch(s)
    },
    [onScroll, scroller, onEndDistance, isFollowing, hold, unhold, notePlace, rowBox, drawAndFetch]
  )

  const renderedRows = useMemo(
    () =>
      rows.slice(first, last).map((item, at) => {
        const index = first + at
        return (
          <Fragment key={keys[index]}>
            {heldRenderItem && index >= heldFrom
              ? heldRenderItem({ item, index: index - heldAt })
              : liveRenderInWindow!({ item, index })}
          </Fragment>
        )
      }),
    [rows, first, last, keys, heldRenderItem, heldFrom, heldAt, liveRenderInWindow]
  )

  return (
    <MobileNativeChatPageScroll
      ref={scroll}
      contentContainerStyle={contentContainerStyle}
      // Let link/file taps land while the composer keyboard is up
      // instead of being swallowed by the dismiss gesture.
      keyboardShouldPersistTaps="handled"
      onScroll={scrolled}
      scrollEventThrottle={16}
    >
      <MobileNativeChatGrowthHoldContext.Provider value={growth}>
        {header}
        {rows.length === 0 ? (
          emptyStateView
        ) : (
          // Key by chat to reset rows; persist disclosures above windowed rows. Block flow avoids relaying out every row for each streamed token.
          <div ref={rowsBoxRef} key={rowKeys.scope} {...mobileNativeChatRowBoxProps}>
            {renderedRows}
          </div>
        )}
        {rows.length > 0 && bottomSpacerHeight > 0 && (
          <div
            aria-hidden="true"
            data-chat-bottom-spacer=""
            style={{ height: bottomSpacerHeight }}
          />
        )}
        {activeFooter}
      </MobileNativeChatGrowthHoldContext.Provider>
    </MobileNativeChatPageScroll>
  )
}
