import type { MobileNativeChatItemJump } from './use-mobile-native-chat-item-navigation'
import { useMobileNativeChatPageItemJump } from './use-mobile-native-chat-page-item-jump'
import {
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
import {
  mobileNativeChatRowBoxProps,
  type MobileNativeChatScrollNode
} from './mobile-native-chat-reading-place'
import { PinnableRow, usePinnedWindow } from './mobile-native-chat-row-pin'
import * as chatWindow from './mobile-native-chat-windowing'
import type { MobileNativeChatListHandle } from './use-mobile-native-chat-tail-follow'
import type { MobileNativeChatScrollRoots } from './mobile-native-chat-scroll-roots'
import { scrollWritesStopMomentum } from './mobile-native-chat-scroll-motion'
import {
  connectMobileNativeChatScrollContact,
  type MobileNativeChatScrollEventTarget
} from './mobile-native-chat-scroll-gesture'
import {
  savedMobileNativeChatDrawn,
  useMobileNativeChatPlaceKeeper,
  type MobileNativeChatDrawn
} from './use-mobile-native-chat-place-keeper'
import {
  createMobileNativeChatGrowthHold,
  MobileNativeChatGrowthHoldContext,
  resolveHeldRowDisclosure,
  resolveMobileNativeChatHeldRows
} from './mobile-native-chat-growth-hold'

// Wait for scroll and touch rest before corrections so iOS momentum is not interrupted.
const REST_MS = 300

type Row = { item: NativeChatMessage; index: number }
type Scroller = MobileNativeChatScrollNode & MobileNativeChatScrollEventTarget
// RN 0.88 types these handles as native tags; on web they are the DOM nodes this list observes.
const isScroller = (node: unknown): node is Scroller =>
  typeof node === 'object' && node !== null && 'addEventListener' in node
type Held = {
  rows: readonly NativeChatMessage[]
  footer: ReactElement | null
  // Freeze renderItem too: grouping/turn context changes a row even if its message is unchanged.
  renderItem: (row: Row) => ReactElement
  resolveRow?: chatWindow.ResolveRowDisclosure
  layoutKey: string
}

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
  onNearTop
}: Props): ReactElement {
  const scroll = useRef<ScrollViewInstance>(null)
  const scroller = useCallback((): Scroller | null => {
    const node: unknown = scroll.current?.getScrollableNode()
    return isScroller(node) ? node : null
  }, [])

  // Hold below-reader growth during a fling: correcting scroll mid-fling stops iOS momentum. Keep the hold in a ref to avoid a render until release.
  const heldRef = useRef<Held | null>(null)
  const [, release] = useState(0)
  const redraw = useCallback(() => release((n) => n + 1), [])
  const held = heldRef.current?.layoutKey === layoutKey ? heldRef.current : null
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
  const { first, last, pin, paused } = usePinnedWindow(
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
  const touching = useRef(false)
  const readerScrolledAt = useRef(0)
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const liveSnap: Held = { rows: liveRows, footer: liveFooter, renderItem, resolveRow, layoutKey }
  const live = useRef(liveSnap)
  const ask = useRef(onNearTop)
  // Read latest committed geometry from event handlers between renders.
  const { heights } = rowHeights
  const commit = { first, last, opening, n, rows, keys, indexOf, layoutKey, rowKeys, heights }
  const latest = useRef({ ...commit, paused, rowHeights, resolveRow: resolve })
  useLayoutEffect(() => {
    latest.current = { ...commit, paused, rowHeights, resolveRow: resolve }
    ask.current = onNearTop
    live.current = liveSnap
    if (heldRef.current && heldRef.current.layoutKey !== layoutKey) {
      heldRef.current = live.current
    }
  })

  const write = useCallback((s: MobileNativeChatScrollNode, to: number) => {
    const top = Math.min(0, Math.max(to, s.clientHeight - s.scrollHeight))
    if (Math.abs(top - s.scrollTop) >= 0.5) {
      s.scrollTop = top
      own.current = s.scrollTop
    }
  }, [])

  const resting = useCallback(
    () => !touching.current && Date.now() - readerScrolledAt.current >= REST_MS,
    []
  )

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

  const settle = useRef(() => {})
  const [growth] = useState(createMobileNativeChatGrowthHold)
  const [stepGate] = useState(chatWindow.createWindowStepGate)
  const unhold = useCallback(() => {
    const was = heldRef.current
    if (was) {
      heldRef.current = null
      growth.set(false)
      clearTimeout(settleTimer.current)
      if (was !== live.current) {
        redraw()
      }
    }
  }, [growth, redraw])
  const hold = useCallback(() => {
    if (touching.current || !isFollowing()) {
      heldRef.current ??= live.current
      growth.set(true)
      clearTimeout(settleTimer.current)
      settleTimer.current = setTimeout(() => settle.current(), REST_MS)
    }
  }, [growth, isFollowing])
  useLayoutEffect(() => {
    settle.current = () => {
      if (resting() || (!touching.current && isFollowing())) {
        unhold()
        const s = scroller()
        if (s && latest.current.last < latest.current.n) {
          drawAndFetch(s)
        }
      } else {
        settleTimer.current = setTimeout(() => settle.current(), REST_MS)
      }
    }
  })
  // A hidden chat keeps its hold but loses the timer and touch listeners; settle it again when the chat shows.
  useEffect(() => {
    if (heldRef.current) {
      settle.current()
    }
    return () => {
      clearTimeout(settleTimer.current)
      stepGate.reset()
      touching.current = false
    }
  }, [stepGate])

  const drawAndFetch = useCallback(
    (s: Scroller, freshTail = false, fromLayout = false) => {
      if (latest.current.paused) {
        return
      }
      const cur = latest.current
      const step = chatWindow.stepMobileNativeChatWindow(
        s,
        cur,
        freshTail || isFollowing(),
        scrollMotion.current.dir,
        resting(),
        !scrollWritesStopMomentum()
      )
      if (step.nextFirst !== cur.first || step.nextLast !== cur.last) {
        if (stepGate.allow(fromLayout, redraw)) {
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
    [isFollowing, redraw, resting, stepGate]
  )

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

  const drawnBounds = useRef<{ h?: string; s: number }>({ s: bottomSpacerHeight })
  useLayoutEffect(() => {
    const s = scroller()
    if (!s) {
      return
    }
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

  useEffect(() => {
    const s = scroller()
    if (!s) {
      return
    }
    // A release that hands over to a fling comes right after a scroll, which still counts.
    const down = () => {
      touching.current = true
      hold()
    }
    const up = () => {
      touching.current = false
      if (heldRef.current) {
        clearTimeout(settleTimer.current)
        settle.current()
      }
    }
    const contact = connectMobileNativeChatScrollContact(s, down, up, { capture: true })
    return () => {
      contact.dispose()
      touching.current = false
    }
  }, [scroller, hold])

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
        notePlace(s)
      }
      drawAndFetch(s)
    },
    [onScroll, scroller, onEndDistance, isFollowing, hold, unhold, notePlace, drawAndFetch]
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
          <div key={rowKeys.scope} {...mobileNativeChatRowBoxProps}>
            {rows.slice(first, last).map((item, at) => {
              const index = first + at
              return (
                <PinnableRow key={keys[index]} rowKey={keys[index]} pin={pin}>
                  {held && index >= heldFrom
                    ? held.renderItem({ item, index: index - heldAt })
                    : renderItem({ item, index })}
                </PinnableRow>
              )
            })}
          </div>
        )}
        {rows.length > 0 && bottomSpacerHeight > 0 && (
          <div
            aria-hidden="true"
            data-chat-bottom-spacer=""
            style={{ height: bottomSpacerHeight }}
          />
        )}
        {held ? held.footer : liveFooter}
      </MobileNativeChatGrowthHoldContext.Provider>
    </MobileNativeChatPageScroll>
  )
}
