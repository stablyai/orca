import { ArrowUpDown, Settings } from 'lucide-react-native'
import { memo, useCallback, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react'
import { Alert, ScrollView, Text, View } from 'react-native'
import Animated, {
  useAnimatedRef,
  useAnimatedScrollHandler,
  useSharedValue
} from 'react-native-reanimated'
import { BottomDrawer, PushLevels } from '../../components/bottom-drawer/BottomDrawer'
import { LIST_LEADING_INSET, ListGroup, ListRow } from '../../components/list/ListGroup'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { DragReorderList } from '../../components/reorder/DragReorderList'
import { setDragReorderScrollEnabled } from '../../components/reorder/drag-reorder-scroll-lock'
import { translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { HomeAttentionDot } from './HomeAttentionDot'
import { HOME_TAB_ICONS } from './home-tab-icons'
import {
  HOME_BAR_SLOTS,
  setHomeTabOrder,
  withListedOrder,
  type HomeDestinationId
} from './home-tab-order'
import type { HomeTabId } from './home-tabs'
import { MobileHomeTabBar, useHomeTabLabels, type HomeTabBadges } from './MobileHomeTabBar'

// The row that splits the list: what sits above it has a slot in the bar.
const IN_MORE = 'in-more'
type Entry = HomeDestinationId | typeof IN_MORE

const entryKey = (entry: Entry) => entry
const isDestinationEntry = (entry: Entry): entry is HomeDestinationId => entry !== IN_MORE

function saveOrder(order: readonly HomeDestinationId[] | null) {
  setHomeTabOrder(order, () => {
    Alert.alert(
      translate('home.more.saveFailed', 'Could not save tab order. Previous order restored.')
    )
  })
}

type OpenItem = (id: HomeDestinationId | 'settings') => void
type SheetProps = {
  order: readonly HomeDestinationId[]
  /** The owner arranged it, so Reset has something to undo. */
  arranged: boolean
  active: HomeTabId
  bottomInset: number
  badges: HomeTabBadges
  /** Artifacts is listed only while a computer offers it or it holds a slot in the bar. */
  showArtifacts: boolean
  onOpen: OpenItem
  onClose: () => void
}

/** What has no slot in the bar, and Settings. Edit tabs swaps in every destination, to drag in or out of
 *  the bar shown under the sheet. */
export function HomeMoreSheet({
  visible,
  order,
  arranged,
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
  // Keeps a late availability reply from rebuilding gestures mid-drag.
  const [frozen, setFrozen] = useState<Pick<SheetProps, 'showArtifacts'> | null>(null)
  const [editing, setEditing] = useState(false)
  const previewRef = useRef<PreviewHandle>(null)
  const previewBelow = useCallback((next: readonly HomeDestinationId[] | null) => {
    previewRef.current?.show(next)
  }, [])
  return (
    <BottomDrawer
      visible={visible}
      onClose={onClose}
      onAfterClose={() => {
        setFrozen(null)
        setEditing(false)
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
      <PushLevels level={editing ? 'edit' : 'menu'} depth={editing ? 1 : 0} shrink>
        {editing ? (
          <View style={styles.shrink}>
            <SheetHeader
              title={t('home.more.dragToReorder', 'Drag to reorder')}
              leading={
                arranged
                  ? { label: t('home.more.resetOrder', 'Reset'), onPress: () => saveOrder(null) }
                  : undefined
              }
              trailing={{ label: t('common.done', 'Done'), onPress: onClose }}
            />
            <TabOrderList
              order={order}
              active={active}
              showArtifacts={frozen?.showArtifacts ?? showArtifacts}
              onFreeze={setFrozen}
              onPreview={onRailPreview ?? previewBelow}
            />
          </View>
        ) : (
          <MoreMenu
            ids={order.slice(HOME_BAR_SLOTS).filter((id) => id !== 'artifacts' || showArtifacts)}
            active={active}
            badges={badges}
            onOpen={onOpen}
            onEdit={() => setEditing(true)}
          />
        )}
      </PushLevels>
    </BottomDrawer>
  )
}

function MoreMenu(props: {
  ids: readonly HomeDestinationId[]
  active: HomeTabId
  badges: HomeTabBadges
  onOpen: OpenItem
  onEdit: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const labels = useHomeTabLabels()
  return (
    <ScrollView
      style={styles.shrink}
      contentContainerStyle={[styles.content, styles.menu]}
      alwaysBounceVertical={false}
      showsVerticalScrollIndicator={false}
    >
      <ListGroup separatorInset={LIST_LEADING_INSET}>
        {props.ids.map((id) => {
          const Icon = HOME_TAB_ICONS[id]
          return (
            <ListRow
              key={id}
              title={labels[id]}
              leading={<Icon size={22} color={colors.textPrimary} active={id === props.active} />}
              accessory={props.badges[id] ? <HomeAttentionDot /> : undefined}
              onPress={() => props.onOpen(id)}
            />
          )
        })}
      </ListGroup>
      <ListGroup separatorInset={LIST_LEADING_INSET}>
        <ListRow
          title={t('home.more.settings', 'Settings')}
          leading={<Settings size={22} color={colors.textPrimary} strokeWidth={1.5} />}
          onPress={() => props.onOpen('settings')}
        />
        <ListRow
          title={t('home.more.editTabs', 'Edit tabs')}
          leading={<ArrowUpDown size={22} color={colors.textPrimary} strokeWidth={1.5} />}
          onPress={props.onEdit}
        />
      </ListGroup>
    </ScrollView>
  )
}

// Memoized: Home redraws as agents report, and a rerender during a drag can cancel it.
const TabOrderList = memo(function TabOrderList({
  order,
  active,
  showArtifacts,
  onPreview,
  onFreeze
}: Pick<SheetProps, 'order' | 'active' | 'showArtifacts'> & {
  onFreeze: (snapshot: Pick<SheetProps, 'showArtifacts'> | null) => void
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
      onFreeze(dragging ? { showArtifacts } : null)
      setDragReorderScrollEnabled(scrollRef, !dragging)
      if (!dragging) {
        onPreview(null)
      }
    },
    [scrollRef, onPreview, onFreeze, showArtifacts]
  )
  const row = (id: HomeDestinationId) => {
    const Icon = HOME_TAB_ICONS[id]
    return (
      <ListRow
        key={id}
        title={labels[id]}
        leading={<Icon size={22} color={colors.textPrimary} active={id === active} />}
      />
    )
  }
  return (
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
      <View>
        <Text style={[styles.splitLabel, styles.firstLabel]} accessibilityRole="header">
          {t('home.more.inBar', 'In your tab bar')}
        </Text>
        <ListGroup separatorInset={LIST_LEADING_INSET}>
          <DragReorderList
            items={entries}
            itemKey={entryKey}
            canMove={isDestinationEntry}
            fixedRowsHoldSlots
            liftFromRow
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
      </View>
    </Animated.ScrollView>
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
  // Clears the sheet's grabber, which a header's own height does elsewhere.
  menu: { paddingTop: spacing.md },
  firstLabel: { paddingHorizontal: spacing.lg, paddingTop: spacing.xs, paddingBottom: spacing.xsm },
  split: {
    backgroundColor: colors.sheetSurface,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.xsm
  },
  splitLabel: { ...type.sectionHeader, color: colors.textSecondary }
}))
