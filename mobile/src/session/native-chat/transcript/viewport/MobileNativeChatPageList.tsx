import { KEYBOARD_RIDE_LAID } from '../../../../components/motion/keyboard-ride-laid'
import type { MobileNativeChatItemJump } from './use-mobile-native-chat-item-navigation'
import { useMobileNativeChatPageItemJump } from './use-mobile-native-chat-page-item-jump'
import {
  Fragment,
  useCallback,
  useEffect,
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
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { MobileNativeChatRowKeys } from '../projection/mobile-native-chat-row-keys'
import { MobileNativeChatPageScroll } from './MobileNativeChatPageScroll'
import {
  mobileNativeChatRowBoxProps,
  type MobileNativeChatScrollNode
} from './mobile-native-chat-reading-place'
import * as chatWindow from './mobile-native-chat-windowing'
import type { MobileNativeChatListHandle } from './use-mobile-native-chat-tail-follow'
import type { MobileNativeChatScrollRoots } from './mobile-native-chat-scroll-roots'
import { scrollWritesStopMomentum } from './mobile-native-chat-scroll-motion'
import { useMobileNativeChatSpacerSlack } from './use-mobile-native-chat-spacer-slack'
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
  sameMobileNativeChatHeldSnap,
  type MobileNativeChatCommitStamp
} from './mobile-native-chat-growth-hold'
import { useMobileNativeChatScrollHold } from './use-mobile-native-chat-scroll-hold'
import { useMobileNativeChatSendPin } from './use-mobile-native-chat-send-pin'
import { useMobileNativeChatPageListHandle } from './use-mobile-native-chat-page-list-handle'
import { useMobileNativeChatTopTrip } from './use-mobile-native-chat-top-trip'
import * as rowSlide from './mobile-native-chat-row-slide'
import { useMobileNativeChatStepsLeft } from './use-mobile-native-chat-steps-left'

type Row = { item: NativeChatMessage; index: number }
type RenderRow = ((row: Row) => ReactElement) | null
type CommitStamp = MobileNativeChatCommitStamp<ReactElement | null, RenderRow>
type Scroller = MobileNativeChatScrollNode & MobileNativeChatScrollEventTarget
// RN 0.88 types these handles as native tags; on web they are the DOM nodes this list observes.
const isScroller = (node: unknown): node is Scroller =>
  typeof node === 'object' && node !== null && 'addEventListener' in node
type Props = {
  itemJump?: MobileNativeChatItemJump
  roots?: MobileNativeChatScrollRoots
  ref: Ref<MobileNativeChatListHandle>
  isFollowing: () => boolean
  /** The reader left the end only by opening a row. */
  detachedByOpenRow: () => boolean
  onEndDistance: (fromEnd: number, byReader: boolean) => void
  /** The reader is back where they left `scope`, away from its tail. */
  onPlaceRestored: (scope: string) => void
  rows: readonly NativeChatMessage[]
  rowKeys: MobileNativeChatRowKeys
  renderItem: (row: Row) => ReactElement
  runs?: ReadonlyMap<number, readonly NativeChatMessage[]>
  resolveRow?: chatWindow.ResolveRowDisclosure
  // Regrouping changes layout, so preserve the reading place through the update.
  layoutKey: string
  /** Counts the turns that ended while this chat was shown. */
  turnEnds?: number
  /** The steps of a turn that ended under the reader have left the screen. */
  onStepsLeft?: () => void
  contentContainerStyle: StyleProp<ViewStyle>
  header: ReactElement | null
  footer: ReactElement | null
  emptyStateView: ReactElement | null
  onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
  onNearTop?: () => void
  /** The loaded rows don't fill the screen. */
  onUnderfilled?: () => void
  /** The turn a send pinned is still running. */
  pinnedTurn?: () => boolean
  onSendPinned?: () => void
  onSentRowGone?: (fromEnd: number) => void
  onLeaveTail: () => void
  onReturnToTail: () => void
  /** The list drew its latest rows and put the reader back in place. */
  onLaidOut: () => void
}

// End anchoring handles prepends. Scroll writes during a WebKit fling stop its momentum.
export function MobileNativeChatPageList({
  ref,
  itemJump,
  roots,
  isFollowing,
  detachedByOpenRow,
  onEndDistance,
  onPlaceRestored,
  rows: liveRows,
  rowKeys,
  renderItem,
  runs,
  resolveRow,
  layoutKey,
  turnEnds = 0,
  onStepsLeft,
  contentContainerStyle,
  header,
  footer: liveFooter,
  emptyStateView,
  onScroll,
  onNearTop,
  onUnderfilled,
  pinnedTurn,
  onSendPinned,
  onSentRowGone,
  onLeaveTail,
  onReturnToTail,
  onLaidOut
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
  const readerScrolledAt = useRef(0)
  const [stepGate] = useState(chatWindow.createWindowStepGate)
  const onSettledRef = useRef<(s: Scroller) => void>(() => {})
  const onHoldDispose = useCallback(() => stepGate.reset(), [stepGate])
  // Freeze the keys and renderer too, since a regroup can change both without changing the message.
  const liveSnap = {
    rows: liveRows,
    footer: liveFooter,
    renderItem,
    resolveRow,
    layoutKey,
    rowKeys,
    turnEnds
  }
  const { heldRef, held, touching, growth, resting, hold, unhold } = useMobileNativeChatScrollHold({
    liveSnap,
    scroller,
    isFollowing,
    readerScrolledAt,
    redraw,
    onSettled: useCallback((s: Scroller) => onSettledRef.current(s), []),
    onDispose: onHoldDispose
  })
  const { rows, heldFrom, heldAt } = useMemo(
    () => resolveMobileNativeChatHeldRows(held, liveRows, rowKeys, runs),
    [held, liveRows, rowKeys, runs]
  )
  const keyOf = rows === held?.rows ? held.rowKeys.keyOf : rowKeys.keyOf
  const keys = useMemo(() => rows.map(keyOf), [rows, keyOf])
  const indexOf = useMemo(() => {
    const index = new Map<string, number>()
    keys.forEach((key, at) => index.set(key, at))
    return index
  }, [keys])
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
  const slack = useMobileNativeChatSpacerSlack(bottomSpacerHeight)
  const own = useRef<number | null>(null)
  const scrollMotion = useRef<chatWindow.ScrollMotion>({ scope: '', top: 0, dir: 'idle', width: 0 })
  chatWindow.syncScrollMotion(scrollMotion.current, rowKeys.scope)
  const ask = useRef(onNearTop)
  const askToFill = useRef(onUnderfilled)
  // Read latest committed geometry from event handlers between renders.
  const { heights } = rowHeights
  const commit = {
    first,
    last,
    opening,
    n,
    heldAt,
    rows,
    keys,
    indexOf,
    layoutKey,
    rowKeys,
    heights,
    drawn
  }
  const drawsLive = !held || sameMobileNativeChatHeldSnap(held, liveSnap)
  const latest = useRef({ ...commit, rowHeights, resolveRow: resolve, drawsLive })
  useLayoutEffect(() => {
    latest.current = { ...commit, rowHeights, resolveRow: resolve, drawsLive }
    ask.current = onNearTop
    askToFill.current = onUnderfilled
  })

  const write = useCallback((s: MobileNativeChatScrollNode, to: number, layoutFrom?: number) => {
    const top = Math.min(0, Math.max(to, s.clientHeight - s.scrollHeight))
    if (Math.abs(top - s.scrollTop) >= 0.5) {
      s.scrollTop = top
      own.current = s.scrollTop
      // A coalesced event includes reader movement on both sides of a layout adjustment.
      const pending = layoutFrom === undefined ? 0 : layoutFrom - scrollMotion.current.top
      scrollMotion.current.top = own.current - pending
    } else if (layoutFrom === undefined && sendPin.easing()) {
      own.current = s.scrollTop
    }
  }, [])

  const { notePlace, noteScroll, keepPlace, forgetPlace } = useMobileNativeChatPlaceKeeper({
    latest,
    roots,
    rowBox,
    isFollowing,
    detachedByOpenRow,
    resting,
    write,
    setDrawn,
    onEndDistance,
    onPlaceRestored
  })

  const sendPin = useMobileNativeChatSendPin(
    { rowBox, scroller, latest, write, resting, notePlace, forgetPlace, setDrawn },
    { pinnedTurn, onSendPinned, onSentRowGone, onEndDistance }
  )

  const { easing: busy } = sendPin
  const slide = rowSlide.useMobileNativeChatRowSlide(scroll, rowsBoxRef, sendPin, isFollowing)
  const foldStepsLeft = useMobileNativeChatStepsLeft(onStepsLeft, { latest, rowBox, resting, busy })

  const topTrip = useMobileNativeChatTopTrip({
    scroller,
    rowBox,
    latest,
    roots,
    isFollowing,
    write,
    setDrawn,
    sendPin,
    notePlace,
    keepPlace,
    forgetPlace,
    unhold,
    redraw,
    onLeaveTail,
    onReturnToTail
  })

  const drawAndFetch = useCallback(
    (s: Scroller, freshTail = false, fromLayout = false) => {
      if (topTrip.drawing()) {
        return
      }
      const cur = latest.current
      const box = rowBox()
      const step = chatWindow.stepMobileNativeChatWindow(
        s,
        cur,
        freshTail || isFollowing(),
        scrollMotion.current,
        resting(),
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
      } else if (step.underfilled) {
        askToFill.current?.()
      }
      foldStepsLeft(s)
    },
    [foldStepsLeft, isFollowing, redraw, resting, rowBox, stepGate, topTrip]
  )

  const settleLayout = useCallback(
    (s: Scroller, force = false, fromLayout = false) => {
      slide.layout(() => {
        drawAndFetch(s, topTrip.placeAfterLayout(s, force), fromLayout)
        if (latest.current.drawsLive) {
          onLaidOut()
        }
      })
    },
    [drawAndFetch, onLaidOut, slide, topTrip]
  )

  useLayoutEffect(() => {
    const settled = (s: Scroller) => {
      const slackReleased = slack.release()
      if ((sendPin.dropRoom(s) || slackReleased) && !topTrip.layout(s)) {
        keepPlace(s, true)
      }
      if (latest.current.last < latest.current.n) {
        drawAndFetch(s)
      }
      foldStepsLeft(s)
    }
    onSettledRef.current = (s) => slide.still(() => settled(s))
  }, [drawAndFetch, foldStepsLeft, keepPlace, sendPin, slack, slide, topTrip])

  const { markRows } = useMobileNativeChatPageListHandle(ref, {
    scroller,
    write,
    sendPin,
    latest,
    setDrawn,
    touching,
    isFollowing,
    unhold,
    redraw,
    notePlace,
    slide,
    settleLayout,
    cancelTopTrip: topTrip.cancel
  })

  useMobileNativeChatPageItemJump({
    itemJump,
    scroller,
    forgetPlace: topTrip.forgetPlace,
    first,
    keepDrawn: (at) => setDrawn(chatWindow.drawnStateFor(rowKeys.scope, keys, at, last)),
    write
  })

  const heldRenderItem = held?.renderItem
  const liveRenderInWindow = heldRenderItem && first >= heldFrom ? null : renderItem
  const drawnBounds = useRef<{ h?: string }>({})
  const committedListRef = useRef<CommitStamp | null>(null)
  const activeFooter = held ? held.footer : liveFooter
  const stamp: CommitStamp = {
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
    // Chromium keeps a touch scroll's offset from the top, so rows drawn or cut above would carry the reader with them; a write hands the scroll the end-anchored offset.
    if (keys[first] !== drawnBounds.current.h) {
      drawnBounds.current.h = keys[first]
      if (!resting() && !scrollWritesStopMomentum()) {
        const top = s.scrollTop
        s.scrollTop = top - 1
        write(s, top, top)
      }
    }
    // Track bottom-spacer shrink (not `last` index) so history prepends do not look like below-viewport mounts.
    const force = slack.layout(rowsBoxRef.current, bottomSpacerHeight, !resting() && !isFollowing())
    settleLayout(s, force, true)
  })

  // Content and viewport resizes (e.g. the composer growing) bypass commits; restore nested scroll boxes first.
  useEffect(() => {
    const s = scroller()
    if (!s) {
      return
    }
    const settle = () => settleLayout(s)
    const stop = chatWindow.observeMobileNativeChatResize(
      scroll.current?.getScrollableNode(),
      scroll.current?.getInnerViewNode(),
      roots,
      (width) => chatWindow.syncViewportWidth(scrollMotion.current, width, latest.current, redraw),
      settle
    )
    s.addEventListener(KEYBOARD_RIDE_LAID, settle)
    return () => {
      stop?.()
      s.removeEventListener(KEYBOARD_RIDE_LAID, settle)
    }
  }, [scroller, roots, settleLayout, redraw])

  const scrolled = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      onScroll(event)
      const s = scroller()
      if (!s) {
        return
      }
      const holds = sendPin.easing() || (detachedByOpenRow() && s.scrollHeight > s.clientHeight)
      if (own.current !== null && holds) {
        // Rows undrawn or folded shorten the chat, and the browser clamps our write to its new top.
        own.current = Math.max(own.current, Math.min(0, s.clientHeight - s.scrollHeight))
      }
      const byReader = own.current === null || Math.abs(s.scrollTop - own.current) >= 1
      // RN Web repeats the last scroll event 100 ms after scrolling stops; keep our write so that repeat is ours too.
      if (byReader) {
        own.current = null
        readerScrolledAt.current = Date.now()
        sendPin.interrupt()
        topTrip.readerScrolled(s.scrollTop - scrollMotion.current.top)
      }
      chatWindow.trackScrollMotion(scrollMotion.current, s.scrollTop, byReader)
      slack.landAtEnd(s, write)
      if (byReader || !sendPin.easing()) {
        onEndDistance(Math.max(0, -s.scrollTop), byReader)
      }
      if (isFollowing() && !touching.current) {
        unhold()
      } else if (byReader) {
        hold()
      }
      if (byReader) {
        noteScroll(s)
      }
      drawAndFetch(s)
    },
    [
      onScroll,
      scroller,
      onEndDistance,
      isFollowing,
      detachedByOpenRow,
      hold,
      unhold,
      noteScroll,
      drawAndFetch,
      sendPin,
      slack,
      topTrip,
      write
    ]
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
      onScroll={(event) => slide.still(() => scrolled(event))}
      scrollEventThrottle={16}
    >
      <MobileNativeChatGrowthHoldContext.Provider value={growth}>
        <rowSlide.MobileNativeChatTurnEndMark
          scope={rowKeys.scope}
          turnEnds={held ? held.turnEnds : turnEnds}
          mark={markRows}
        />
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
