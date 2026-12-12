import { useCallback, useMemo, type ReactNode } from 'react'
import { View, type ScrollViewInstance, type StyleProp, type ViewStyle } from 'react-native'
import Animated, {
  runOnJS,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useSharedValue
} from 'react-native-reanimated'
import { closeOpenSwipeRow } from '../../components/list/SwipeRowActions'
import { DragReorderList } from '../../components/reorder/DragReorderList'
import { setDragReorderScrollEnabled } from '../../components/reorder/drag-reorder-scroll-lock'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { layout, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { homeListStylesSheet } from '../home-list-styles'
import { MobileHomeSectionHeading } from '../MobileHomeSectionHeading'
import type { MobileHomeTabTitleState } from '../tabs/MobileHomeTabHeader'
import {
  groupUnpinnedHomeBotRowsByComputer,
  homeBotOrderKey,
  partitionHomeBotRows,
  reorderPinnedHomeBots,
  reorderUnpinnedHomeBots,
  setHomeBotPinned,
  useHomeBotOrder
} from './home-bot-order'
import type { HomeBotRow } from './home-bot-rows'
import { retryHomeBotOrderAction } from './home-bot-order-actions'
import { MobileHomeBotRow, MobileHomeBotRows } from './MobileHomeBotRow'

// Matches MobileBotRowView's title inset: row horizontal padding + 32 pt avatar + gap.
const BOT_ROW_SEPARATOR_INSET = spacing.lg + 32 + spacing.md

/**
 * Scrollable Bots tab body with pinned and unpinned sections, swipe-to-pin, and long-press
 * drag-to-reorder. Multi-computer setups keep per-computer sections for unpinned bots while
 * letting pinned bots from any computer sit together at the top.
 */
export function MobileHomeBotsList(props: {
  rows: readonly HomeBotRow[]
  grouped: boolean
  /** False while search or filters narrow the list, so dragging never scrambles hidden bots. */
  reorderable: boolean
  tabTitle: MobileHomeTabTitleState
  contentContainerStyle: StyleProp<ViewStyle>
  pageTitle: ReactNode
  beforeRows?: ReactNode
  empty?: ReactNode
  footer?: ReactNode
  onOpen: (row: HomeBotRow, paneKey?: string) => void
}) {
  const { rows, grouped, reorderable, tabTitle, onOpen } = props
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const list = useThemedStyles(homeListStylesSheet)
  const order = useHomeBotOrder(rows)

  const scrollRef = useAnimatedRef<Animated.ScrollView>()
  const scrollOffsetY = useSharedValue(0)
  const scrollContentHeight = useSharedValue(0)
  const { syncScrollOffset } = tabTitle.collapsing
  const onListScroll = useAnimatedScrollHandler((event) => {
    const y = event.contentOffset.y
    scrollOffsetY.value = y
    runOnJS(syncScrollOffset)(y)
  })
  const tabTitleRef = tabTitle.scrollProps.ref
  const setListScrollRef = useCallback(
    (node: ScrollViewInstance | null) => {
      scrollRef(node)
      tabTitleRef(node)
    },
    [scrollRef, tabTitleRef]
  )
  // Toggled imperatively: a rerender during the drag rebuilds row gestures and can cancel it.
  const onDragActiveChange = useCallback(
    (active: boolean) => {
      if (active) {
        closeOpenSwipeRow()
      }
      setDragReorderScrollEnabled(scrollRef, !active)
    },
    [scrollRef]
  )
  const handleTogglePin = useCallback(
    (row: HomeBotRow, pinned: boolean) => {
      const key = homeBotOrderKey(row)
      void retryHomeBotOrderAction(() => setHomeBotPinned(key, pinned), t)
    },
    [t]
  )
  const handleReorderPinned = useCallback(
    (keys: string[]) => retryHomeBotOrderAction(() => reorderPinnedHomeBots(keys), t),
    [t]
  )
  const handleReorderUnpinned = useCallback(
    (keys: string[]) => retryHomeBotOrderAction(() => reorderUnpinnedHomeBots(keys), t),
    [t]
  )

  const { pinnedRows, unpinnedRows } = useMemo(
    () => partitionHomeBotRows(rows, order),
    [rows, order]
  )
  const pinnedKeySet = useMemo(() => new Set(pinnedRows.map((row) => row.key)), [pinnedRows])
  const pinnedNamed = useMemo(
    () => (grouped ? new Set(pinnedRows.map((row) => row.key)) : undefined),
    [grouped, pinnedRows]
  )
  const computers = useMemo(
    () => (grouped ? groupUnpinnedHomeBotRowsByComputer(rows, order) : []),
    [grouped, rows, order]
  )

  const renderDraggableRow = useCallback(
    (
      row: HomeBotRow,
      pinned: boolean,
      named: ReadonlySet<string> | undefined,
      moveBy?: (delta: -1 | 1) => void
    ) => (
      <MobileHomeBotRow
        row={row}
        divider={false}
        grouped
        nameComputer={named?.has(row.key)}
        pinned={pinned}
        onOpen={onOpen}
        onTogglePin={handleTogglePin}
        moveBy={moveBy}
      />
    ),
    [handleTogglePin, onOpen]
  )

  const renderSectionGroup = (section: {
    items: HomeBotRow[]
    scopeKey: string
    pinned: boolean
    named?: ReadonlySet<string>
    onReorder: (keys: string[]) => Promise<boolean>
  }) =>
    reorderable && section.items.length > 1 ? (
      <DragReorderList
        items={section.items}
        itemKey={homeBotOrderKey}
        scopeKey={section.scopeKey}
        rowPresentation="grouped"
        liftFromRow
        separatorInset={BOT_ROW_SEPARATOR_INSET}
        scrollRef={scrollRef}
        scrollOffsetY={scrollOffsetY}
        scrollContentHeight={scrollContentHeight}
        onDragActiveChange={onDragActiveChange}
        onReorder={section.onReorder}
        renderRow={(row, _handle, moveBy) =>
          renderDraggableRow(row, section.pinned, section.named, moveBy)
        }
      />
    ) : (
      <MobileHomeBotRows
        rows={section.items}
        grouped
        nameComputer={section.named}
        pinnedKeys={pinnedKeySet}
        onOpen={onOpen}
        onTogglePin={handleTogglePin}
      />
    )

  return (
    <Animated.ScrollView
      ref={setListScrollRef}
      onScroll={onListScroll}
      scrollEventThrottle={16}
      {...tabTitle.collapsing.touchHandlers}
      onContentSizeChange={(_width, height) => {
        scrollContentHeight.value = height
      }}
      contentContainerStyle={props.contentContainerStyle}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
    >
      {props.pageTitle}
      <View style={styles.content}>
        {props.beforeRows}
        {props.empty ?? (
          <>
            {pinnedRows.length > 0 ? (
              <View>
                <MobileHomeSectionHeading
                  title={t('home.bots.pinned', 'Pinned')}
                  count={pinnedRows.length}
                  first
                />
                <View style={list.group}>
                  {renderSectionGroup({
                    items: pinnedRows,
                    scopeKey: 'home-bots-pinned',
                    pinned: true,
                    named: pinnedNamed,
                    onReorder: handleReorderPinned
                  })}
                </View>
              </View>
            ) : null}
            {grouped ? (
              computers.map((computer, index) => (
                <View key={computer.placeKey}>
                  <MobileHomeSectionHeading
                    title={computer.label}
                    count={computer.rows.length}
                    first={pinnedRows.length === 0 && index === 0}
                  />
                  <View style={list.group}>
                    {renderSectionGroup({
                      items: computer.rows,
                      scopeKey: `home-bots-computer:${computer.placeKey}`,
                      pinned: false,
                      onReorder: handleReorderUnpinned
                    })}
                  </View>
                </View>
              ))
            ) : unpinnedRows.length > 0 ? (
              <View>
                {pinnedRows.length > 0 ? (
                  <MobileHomeSectionHeading
                    title={t('bots.section.title', 'Bots')}
                    count={unpinnedRows.length}
                    first={false}
                  />
                ) : null}
                <View style={[list.group, pinnedRows.length === 0 && styles.onlyGroup]}>
                  {renderSectionGroup({
                    items: unpinnedRows,
                    scopeKey: 'home-bots-unpinned',
                    pinned: false,
                    onReorder: handleReorderUnpinned
                  })}
                </View>
              </View>
            ) : null}
          </>
        )}
        {props.footer}
      </View>
    </Animated.ScrollView>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  // Grouped like the Feed's Bots section: inset groups on the grey page.
  content: { paddingHorizontal: layout.screenInset },
  onlyGroup: { marginTop: spacing.sm }
}))
