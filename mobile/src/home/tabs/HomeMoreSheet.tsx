import { Lock, Megaphone, Settings } from 'lucide-react-native'
import { memo, useCallback, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react'
import { Alert, Text, View } from 'react-native'
import Animated, {
  useAnimatedRef,
  useAnimatedScrollHandler,
  useSharedValue
} from 'react-native-reanimated'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { SheetTopFade } from '../../components/bottom-drawer/sheet-top-fade'
import { LIST_LEADING_INSET, ListGroup, ListRow } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { DragReorderList } from '../../components/reorder/DragReorderList'
import { setDragReorderScrollEnabled } from '../../components/reorder/drag-reorder-scroll-lock'
import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { ANNOUNCEMENTS } from '../../whats-new/announcements'
import { HOME_TAB_ICONS } from './home-tab-icons'
import {
  HOME_BAR_SLOTS,
  HOME_DESTINATIONS,
  isDefaultHomeTabOrder,
  setHomeTabOrder,
  withListedOrder,
  type HomeDestinationId
} from './home-tab-order'
import type { HomeBarItemId, HomeTabId } from './home-tabs'
import { MobileHomeTabBar, useHomeTabLabels, type HomeTabBadges } from './MobileHomeTabBar'

// The row that splits the list: what sits above it has a slot in the bar.
const IN_MORE = 'in-more'
type Entry = HomeDestinationId | typeof IN_MORE

const entryKey = (entry: Entry) => entry
const isDestinationEntry = (entry: Entry): entry is HomeDestinationId => entry !== IN_MORE

function saveOrder(order: readonly HomeDestinationId[]) {
  setHomeTabOrder(order, () => {
    Alert.alert(
      translate('home.more.saveFailed', 'Could not save tab order. Previous order restored.')
    )
  })
}

type OpenItem = (id: HomeBarItemId | 'settings' | 'whatsNew') => void
type SheetProps = {
  order: readonly HomeDestinationId[]
  active: HomeTabId
  bottomInset: number
  badges: HomeTabBadges
  /** Artifacts is listed only while a computer offers it or it holds a slot in the bar. */
  showArtifacts: boolean
  onOpen: OpenItem
  onClose: () => void
}

/** Every destination in the owner's order: tap one to open it, drag it to move it in or out of the bar. */
export function HomeMoreSheet({
  visible,
  order,
  active,
  bottomInset,
  badges,
  showArtifacts,
  onOpen,
  onClose,
  onAfterClose,
  onRailPreview
}: SheetProps & {
  visible: boolean
  onAfterClose: () => void
  /** Set while Home's tabs stand in the side strip, in view beside the sheet: they follow the drag there. */
  onRailPreview: ((order: readonly HomeDestinationId[] | null) => void) | null
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  // Keep badge updates from rebuilding gestures mid-drag.
  const [frozenBadges, setFrozenBadges] = useState<HomeTabBadges | null>(null)
  // Settled as the sheet starts to rise: a later answer would move the rows, so it waits for the next time.
  const [listsArtifacts, setListsArtifacts] = useState<boolean | null>(null)
  if (visible && listsArtifacts === null) {
    setListsArtifacts(showArtifacts)
  }
  const previewRef = useRef<PreviewHandle>(null)
  const previewBelow = useCallback((next: readonly HomeDestinationId[] | null) => {
    previewRef.current?.show(next)
  }, [])
  return (
    <BottomDrawer
      visible={visible}
      onClose={onClose}
      onAfterClose={() => {
        setFrozenBadges(null)
        setListsArtifacts(null)
        onAfterClose()
      }}
      contentScrollable={false}
      dragContentToDismiss={false}
      footer={
        onRailPreview ? undefined : (
          <PreviewTabBar
            ref={previewRef}
            order={order}
            active={active}
            bottomInset={bottomInset}
            badges={badges}
            moreOpen={visible}
            onOpen={onOpen}
            onClose={onClose}
          />
        )
      }
    >
      <View style={styles.shrink}>
        <SheetHeader
          title={t('home.tabs.more', 'More')}
          leading={
            isDefaultHomeTabOrder(order)
              ? undefined
              : {
                  label: t('home.more.resetOrder', 'Reset'),
                  symbol: 'reset',
                  onPress: () => saveOrder(HOME_DESTINATIONS)
                }
          }
          trailing={{ label: t('common.done', 'Done'), symbol: 'check', onPress: onClose }}
        />
        <DestinationList
          order={order}
          active={active}
          badges={frozenBadges ?? badges}
          showArtifacts={listsArtifacts ?? showArtifacts}
          onFreeze={setFrozenBadges}
          onOpen={onOpen}
          onPreview={onRailPreview ?? previewBelow}
        />
      </View>
    </BottomDrawer>
  )
}

// Memoized: Home redraws as agents report, and a rerender during a drag can cancel it.
const DestinationList = memo(function DestinationList({
  order,
  active,
  badges,
  showArtifacts,
  onOpen,
  onPreview,
  onFreeze
}: Pick<SheetProps, 'order' | 'active' | 'badges' | 'showArtifacts' | 'onOpen'> & {
  onFreeze: (badges: HomeTabBadges | null) => void
  onPreview: (order: readonly HomeDestinationId[] | null) => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const labels = useHomeTabLabels()
  const scrollRef = useAnimatedRef<Animated.ScrollView>()
  const scrollOffsetY = useSharedValue(0)
  const scrollContentHeight = useSharedValue(0)
  const onScroll = useAnimatedScrollHandler((event) => {
    scrollOffsetY.value = event.contentOffset.y
  })
  const entries = useMemo<Entry[]>(() => {
    const listed = order.filter((id) => id !== 'artifacts' || showArtifacts)
    return [...listed.slice(0, HOME_BAR_SLOTS), IN_MORE, ...listed.slice(HOME_BAR_SLOTS)]
  }, [order, showArtifacts])
  const orderOf = (keys: readonly string[]) => {
    const byKey = new Map<string, Entry>(entries.map((entry) => [entry, entry]))
    const listed = keys.flatMap((key) => byKey.get(key) ?? []).filter(isDestinationEntry)
    return withListedOrder(order, listed)
  }
  const onDragActiveChange = useCallback(
    (dragging: boolean) => {
      onFreeze(dragging ? badges : null)
      setDragReorderScrollEnabled(scrollRef, !dragging)
      if (!dragging) {
        onPreview(null)
      }
    },
    [scrollRef, onPreview, onFreeze, badges]
  )
  const row = (id: HomeBarItemId, locked = false) => {
    const Icon = HOME_TAB_ICONS[id]
    const badge = badges[id] ?? 0
    return (
      <ListRow
        key={id}
        title={labels[id]}
        leading={<Icon size={22} color={colors.textPrimary} active={id === active} />}
        value={
          locked
            ? t('home.more.alwaysFirst', 'Always first')
            : badge > 0
              ? String(badge)
              : undefined
        }
        accessory={
          locked ? (
            <View style={styles.lock}>
              <Lock size={15} color={colors.textMuted} />
            </View>
          ) : undefined
        }
        onPress={() => onOpen(id)}
      />
    )
  }
  const list = (
    <Animated.ScrollView
      ref={scrollRef}
      style={styles.shrink}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      onScroll={onScroll}
      scrollEventThrottle={16}
      onContentSizeChange={(_width, height) => {
        scrollContentHeight.value = height
      }}
    >
      <Text style={styles.explainer}>
        {t('home.more.reorderExplainer', 'Drag to reorder. The top 3 show in your tab bar.')}
      </Text>
      <ListGroup separatorInset={LIST_LEADING_INSET} style={styles.groups}>
        <View style={styles.fixedRow}>{row('feed', true)}</View>
        <DragReorderList
          items={entries}
          itemKey={entryKey}
          canMove={isDestinationEntry}
          fixedRowsHoldSlots
          separatorInset={LIST_LEADING_INSET}
          scrollRef={scrollRef}
          scrollOffsetY={scrollOffsetY}
          scrollContentHeight={scrollContentHeight}
          onDragActiveChange={onDragActiveChange}
          onDragOrderChange={(keys) => onPreview(orderOf(keys))}
          onReorder={(keys) => saveOrder(orderOf(keys))}
          renderRow={(entry) =>
            entry === IN_MORE ? (
              <View style={styles.split}>
                <Text style={styles.splitLabel} accessibilityRole="header">
                  {t('home.more.inMore', 'In More')}
                </Text>
              </View>
            ) : (
              row(entry)
            )
          }
        />
      </ListGroup>
      <ListGroup separatorInset={LIST_LEADING_INSET}>
        {ANNOUNCEMENTS.length > 0 ? (
          <ListRow
            title={t('whatsNew.title', 'What’s new')}
            leading={<Megaphone size={22} color={colors.textPrimary} strokeWidth={1.5} />}
            onPress={() => onOpen('whatsNew')}
          />
        ) : null}
        <ListRow
          title={t('home.more.settings', 'Settings')}
          leading={<Settings size={22} color={colors.textPrimary} strokeWidth={1.5} />}
          onPress={() => onOpen('settings')}
        />
      </ListGroup>
    </Animated.ScrollView>
  )
  return (
    <>
      <SheetTopFade list={scrollRef} />
      {list}
    </>
  )
})

type PreviewHandle = { show: (order: readonly HomeDestinationId[] | null) => void }

/** The bar drawn where Home's own sits under the sheet, following a row as it is dragged. */
function PreviewTabBar({
  ref,
  order,
  active,
  bottomInset,
  badges,
  moreOpen,
  onOpen,
  onClose
}: Pick<SheetProps, 'order' | 'active' | 'bottomInset' | 'badges' | 'onOpen' | 'onClose'> & {
  moreOpen: boolean
  ref: Ref<PreviewHandle>
}) {
  const [dragged, setDragged] = useState<readonly HomeDestinationId[] | null>(null)
  useImperativeHandle(ref, () => ({ show: setDragged }), [])
  return (
    <MobileHomeTabBar
      order={dragged ?? order}
      active={active}
      bottomInset={bottomInset}
      badges={badges}
      moreOpen={moreOpen}
      onSelect={onOpen}
      onMore={onClose}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  shrink: { flexGrow: 0, flexShrink: 1, minHeight: 0 },
  content: { gap: spacing.md, paddingBottom: spacing.lg },
  explainer: { ...type.sectionHeader, color: colors.textSecondary, textAlign: 'center' },
  // The sheet shows through between the two groups; each row brings its own surface.
  groups: { backgroundColor: 'transparent' },
  // Reaches a point under the hairline and the row below, so no sheet shows between them.
  fixedRow: { backgroundColor: colors.sheetGroup, paddingBottom: 1, marginBottom: -1 },
  // Lines up with the grips below it.
  lock: { width: 18, alignItems: 'center' },
  split: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xsm
  },
  splitLabel: { ...type.sectionHeader, color: colors.textSecondary }
}))
