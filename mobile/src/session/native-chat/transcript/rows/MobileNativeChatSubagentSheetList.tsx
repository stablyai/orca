import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import {
  FlatList,
  Platform,
  Pressable,
  Text,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ViewStyle
} from 'react-native'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { MobileNativeChatRowProps } from '../projection/use-mobile-native-chat-row-props'
import { MobileNativeChatMessage } from '../messages/MobileNativeChatMessage'
import { MobileNativeChatOpenSubagentContext } from '../messages/mobile-native-chat-open-subagent'
import { MobileNativeChatScrollMotion } from '../viewport/mobile-native-chat-scroll-motion'
import { MobileNativeChatSubagentSheetPrompt } from './MobileNativeChatSubagentSheetPrompt'
import {
  pickSubagentSheetAnchor,
  subagentSheetAnchorShift,
  type SubagentSheetAnchor,
  type SubagentSheetCell
} from './mobile-native-chat-subagent-sheet-anchor'

const ROW_ID = 'subagent-sheet-row:'

function MobileNativeChatSubagentSheetRow({
  item,
  fontScale
}: {
  item: MobileNativeChatRowProps
  fontScale: number
}): React.JSX.Element {
  return (
    <View testID={`${ROW_ID}${item.rowKey}`}>
      <MobileNativeChatMessage {...item} fontScale={fontScale} />
    </View>
  )
}

const MemoSubagentSheetRow = memo(MobileNativeChatSubagentSheetRow)

/** Older-history control shared with the main chat; `onLoadEarlier` is undefined unless a page may be requested now. */
export type MobileNativeChatSubagentSheetHistory = {
  header: ReactElement | null
  onLoadEarlier?: () => void
}

// Newest row sits at offset 0, so the sheet opens on the tail and prepended history never shifts it.
const NEAR_TAIL_PX = 80
const KEEP_TAIL_WHEN_NEAR = { minIndexForVisible: 0, autoscrollToTopThreshold: NEAR_TAIL_PX }
const IS_WEB = Platform.OS === 'web'
// Consecutive pages that add no rows for this child before we stop asking.
const MAX_EMPTY_PAGES = 8
// RN Web passes it through to CSS; ViewStyle doesn't name it.
type NoBrowserAnchoring = ViewStyle & { overflowAnchor: 'none' }
// Chromium would anchor too and double our correction; WKWebView has no CSS anchoring, so we are the only owner.
const WEB_SCROLLER: NoBrowserAnchoring = { overflowAnchor: 'none' }

function domElementOf(node: unknown): HTMLElement | null {
  return typeof HTMLElement !== 'undefined' && node instanceof HTMLElement ? node : null
}

// Layout offsets ignore the inverted list's scaleY(-1), so tops count from the newest end like scrollTop.
function topWithin(el: Element, scroller: Element): number | undefined {
  let top = 0
  let at: Element | null = el
  while (at instanceof HTMLElement && at !== scroller) {
    top += at.offsetTop
    at = at.offsetParent
  }
  return at === scroller ? top : undefined
}

function drawnCells(scroller: HTMLElement): SubagentSheetCell[] {
  return Array.from(scroller.querySelectorAll(`[data-testid^="${ROW_ID}"]`), (el) => ({
    key: el.getAttribute('data-testid')?.slice(ROW_ID.length) ?? '',
    top: topWithin(el, scroller) ?? Number.NaN,
    height: el instanceof HTMLElement ? el.offsetHeight : 0
  })).filter((c) => Number.isFinite(c.top))
}

// The anchor row's older edge, where streamed text pushes it.
function edgeWithin(row: Element, scroller: Element): number | undefined {
  const top = topWithin(row, scroller)
  return top === undefined || !(row instanceof HTMLElement) ? undefined : top + row.offsetHeight
}

// RN Web lacks maintainVisibleContentPosition: keep the reader's text in place when the newest end grows while they are scrolled up.
function useWebNewestEndAnchor(
  list: React.RefObject<FlatList<MobileNativeChatRowProps> | null>
): void {
  useEffect(() => {
    const scroller = domElementOf(list.current?.getScrollableNode())
    const content = scroller?.firstElementChild
    if (!IS_WEB || !scroller || !content || typeof ResizeObserver === 'undefined') {
      return
    }
    // WebKit stops a fling on any scroll write; like the main chat, skip corrections while the reader touches or scrolls and let the moving view absorb the drift.
    const motion = new MobileNativeChatScrollMotion(scroller.scrollTop)
    const detachInput = motion.attach(scroller)
    let anchor: SubagentSheetAnchor | null = null
    // Growth booked since the anchor was picked, written in the same pass.
    let owed = 0
    // Layout offsets ignore the drawer's slide transform; only the bottom edge moving shifts an inverted reader.
    const bottomEdge = (): number => scroller.offsetTop + scroller.clientHeight
    let lastBottom = bottomEdge()
    const remember = (offset: number): void => {
      anchor = offset > NEAR_TAIL_PX ? pickSubagentSheetAnchor(drawnCells(scroller), offset) : null
      if (!anchor) {
        owed = 0
      }
    }
    const pay = (): void => {
      const offset = scroller.scrollTop + owed
      const write = owed !== 0 && motion.mayCorrect()
      owed = 0
      if (!write) {
        return
      }
      list.current?.scrollToOffset({ offset, animated: false })
      motion.wrote(scroller.scrollTop)
      // Track the offset we wrote so a second resize before the scroll event does not count the shift twice.
      remember(scroller.scrollTop)
    }
    // Edges are layout positions, so any anchor move is growth; book it before re-picking, since a scroll event can land before the resize callback.
    const reconcile = (): void => {
      const row = anchor
        ? scroller.querySelector(`[data-testid="${ROW_ID}${CSS.escape(anchor.key)}"]`)
        : null
      owed += subagentSheetAnchorShift(
        anchor,
        row ? edgeWithin(row, scroller) : undefined,
        NEAR_TAIL_PX
      )
      // The bottom edge moves for the prompt card and keyboard, so keep the older edge, as the main chat does; a line above the list moves only the top edge and books nothing.
      const bottom = bottomEdge()
      // Book against the offset the anchor was read at: a grow may already have clamped scrollTop, and the scroll event for that comes later.
      owed +=
        anchor && bottom !== lastBottom
          ? anchor.offset - scroller.scrollTop + lastBottom - bottom
          : 0
      lastBottom = bottom
      // Write first: a grow can clamp scrollTop near the tail, where re-picking would drop what is owed.
      pay()
      remember(scroller.scrollTop)
    }
    const onScroll = (): void => {
      motion.scrolled(
        scroller.scrollTop,
        scroller.scrollHeight - scroller.clientHeight,
        () => false
      )
      reconcile()
    }
    // Runs after layout and before paint, so the reader never sees the shifted frame.
    const observer = new ResizeObserver(reconcile)
    observer.observe(content)
    observer.observe(scroller)
    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      observer.disconnect()
      detachInput()
      scroller.removeEventListener('scroll', onScroll)
    }
  }, [list])
}

const NO_VIEWPORT_HOLD = {}

type NativeViewportHold = {
  onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
  onScrollBeginDrag?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
  onScrollEndDrag?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
  onMomentumScrollBegin?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
  onMomentumScrollEnd?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void
  onLayout?: (event: LayoutChangeEvent) => void
  scrollEventThrottle?: number
}

// Native lists keep their offset when the frame resizes, so the newest end stays put and the older edge slides; shift by the height change to hold the older edge instead.
// Like the web path, a write while the reader drags or the list coasts is dropped: it would stop iOS momentum and land on a stale offset.
function useNativeViewportHold(
  list: React.RefObject<FlatList<MobileNativeChatRowProps> | null>
): NativeViewportHold {
  const offset = useRef(0)
  const bottomEdge = useRef<number | null>(null)
  const dragging = useRef(false)
  const coasting = useRef(false)
  return useMemo((): NativeViewportHold => {
    if (IS_WEB) {
      return NO_VIEWPORT_HOLD
    }
    // Each handler writes its own ref: handing a ref to a helper during render makes the React Compiler skip this hook.
    const track = (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
      offset.current = event.nativeEvent.contentOffset.y
    }
    return {
      scrollEventThrottle: 32,
      onScroll: track,
      onScrollBeginDrag: (event) => {
        dragging.current = true
        track(event)
      },
      onScrollEndDrag: (event) => {
        dragging.current = false
        track(event)
      },
      onMomentumScrollBegin: (event) => {
        coasting.current = true
        track(event)
      },
      onMomentumScrollEnd: (event) => {
        coasting.current = false
        track(event)
      },
      onLayout: (event) => {
        const { y, height: h } = event.nativeEvent.layout
        const next = y + h
        const prev = bottomEdge.current
        bottomEdge.current = next
        if (prev === null || next === prev || offset.current <= NEAR_TAIL_PX) {
          return
        }
        if (dragging.current || coasting.current) {
          return
        }
        offset.current = Math.max(0, offset.current + prev - next)
        list.current?.scrollToOffset({ offset: offset.current, animated: false })
      }
    }
  }, [list])
}

export function MobileNativeChatSubagentSheetList({
  rows,
  prompt,
  fontScale,
  available,
  onOpen,
  history
}: {
  rows: readonly MobileNativeChatRowProps[]
  /** The task the main agent gave this child, drawn above its oldest row. */
  prompt?: string | null
  fontScale: number
  available: ReadonlySet<string>
  onOpen: (agentId: string | null) => void
  history?: MobileNativeChatSubagentSheetHistory
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const openSubagent = useMemo(
    () => ({ open: (agentId: string) => onOpen(agentId), available }),
    [available, onOpen]
  )
  const newestFirst = useMemo(() => rows.toReversed(), [rows])
  const listRef = useRef<FlatList<MobileNativeChatRowProps>>(null)
  useWebNewestEndAnchor(listRef)
  const viewportHold = useNativeViewportHold(listRef)
  const [pausedAtRows, setPausedAtRows] = useState<number | null>(null)
  // New rows for this child lift the pause by changing the count.
  const paused = pausedAtRows === rows.length
  const pendingRows = useRef<number | null>(null)
  const emptyPages = useRef(0)
  const onLoadEarlier = history?.onLoadEarlier
  const requestPage = useCallback(
    (load: () => void) => {
      pendingRows.current = rows.length
      load()
    },
    [rows.length]
  )
  // A page can land without rows for this child, which fires no new end-reached; ask again until rows grow.
  useEffect(() => {
    const asked = pendingRows.current
    if (asked === null) {
      return
    }
    if (rows.length > asked) {
      pendingRows.current = null
      emptyPages.current = 0
      return
    }
    if (!onLoadEarlier) {
      return
    }
    if (emptyPages.current >= MAX_EMPTY_PAGES) {
      pendingRows.current = null
      const stuckAt = rows.length
      // Deferred so the cap shows on the next frame instead of inside this effect pass.
      queueMicrotask(() => setPausedAtRows(stuckAt))
      return
    }
    emptyPages.current += 1
    requestPage(onLoadEarlier)
  }, [onLoadEarlier, requestPage, rows.length])
  const renderItem = useCallback(
    ({ item }: { item: MobileNativeChatRowProps }) => (
      <MemoSubagentSheetRow item={item} fontScale={fontScale} />
    ),
    [fontScale]
  )
  // The cap bounds automatic asks only; the reader can still ask for more.
  const resume = useCallback(() => {
    emptyPages.current = 0
    setPausedAtRows(null)
    if (onLoadEarlier) {
      requestPage(onLoadEarlier)
    }
  }, [onLoadEarlier, requestPage])
  const keyExtractor = useCallback((item: MobileNativeChatRowProps) => item.rowKey, [])
  const empty = (
    <View style={styles.empty}>
      <Text style={styles.emptyText}>{t('chat.subagentGroup.noSteps', 'No steps yet')}</Text>
    </View>
  )
  // The footer is the list's oldest end: the history control, then the task, above the oldest row.
  const olderHeader = !history?.header ? null : paused ? (
    <Pressable accessibilityRole="button" onPress={resume} style={styles.loadEarlier}>
      <Text style={styles.loadEarlierLabel}>
        {t('chat.subagentGroup.loadEarlier', 'Load earlier steps')}
      </Text>
    </Pressable>
  ) : (
    history.header
  )
  const footer =
    olderHeader || prompt ? (
      <>
        {olderHeader}
        {prompt ? (
          <MobileNativeChatSubagentSheetPrompt prompt={prompt} fontScale={fontScale} />
        ) : null}
      </>
    ) : undefined
  return (
    <MobileNativeChatOpenSubagentContext.Provider value={openSubagent}>
      <FlatList
        ref={listRef}
        testID="subagent-sheet-list"
        inverted
        {...viewportHold}
        data={newestFirst}
        extraData={fontScale}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        contentContainerStyle={styles.listContent}
        initialNumToRender={20}
        windowSize={7}
        style={IS_WEB ? WEB_SCROLLER : undefined}
        maintainVisibleContentPosition={IS_WEB ? undefined : KEEP_TAIL_WHEN_NEAR}
        ListFooterComponent={footer}
        ListEmptyComponent={history?.header && !paused ? undefined : empty}
        onEndReached={onLoadEarlier && !paused ? () => requestPage(onLoadEarlier) : undefined}
        onEndReachedThreshold={1}
      />
    </MobileNativeChatOpenSubagentContext.Provider>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  empty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24
  },
  emptyText: {
    color: colors.textMuted,
    fontSize: 14,
    textAlign: 'center'
  },
  loadEarlier: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center'
  },
  loadEarlierLabel: {
    color: colors.textSecondary,
    fontSize: 14
  },
  listContent: {
    paddingHorizontal: 12,
    paddingVertical: 8
  }
}))
