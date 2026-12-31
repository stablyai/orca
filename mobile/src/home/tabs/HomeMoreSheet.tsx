import { Eye, EyeOff, Megaphone, RotateCcw, Settings } from 'lucide-react-native'
import {
  memo,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref
} from 'react'
import { Alert, Pressable, Text, View } from 'react-native'
import Animated, {
  useAnimatedRef,
  useAnimatedScrollHandler,
  useSharedValue
} from 'react-native-reanimated'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { LIST_LEADING_INSET, ListGroup } from '../../components/list/ListGroup'
import { ListRow } from '../../components/list/ListRow'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { DragReorderList } from '../../components/reorder/DragReorderList'
import { setDragReorderScrollEnabled } from '../../components/reorder/drag-reorder-scroll-lock'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { ANNOUNCEMENTS } from '../../whats-new/announcements'
import { HOME_TAB_ICONS } from './home-tab-icons'
import {
  isDefaultHomeTabConfig,
  reorderHomeTabs,
  resetHomeTabConfig,
  setHomeTabConfig,
  toggleHomeTabHidden,
  type HomeTabConfig
} from './home-tab-order'
import type { HomeBarItemId, HomeTabId } from './home-tabs'
import { MobileHomeTabBar, useHomeTabLabels, type HomeTabBadges } from './MobileHomeTabBar'

const IN_MORE = 'in-more'
const HIDDEN_SPLIT = 'hidden-split'
// Fixed single-line row height avoids AutoHeight / onMeasure feedback loops on Android.
const MORE_ROW_HEIGHT = 52
type Entry = HomeBarItemId | typeof IN_MORE | typeof HIDDEN_SPLIT

const entryKey = (entry: Entry) => entry
const isTabEntry = (entry: Entry): entry is HomeBarItemId =>
  entry !== IN_MORE && entry !== HIDDEN_SPLIT

type OpenItem = (id: HomeBarItemId | 'settings' | 'whatsNew') => void

function reorderKeys(config: HomeTabConfig, keys: string[]): HomeTabConfig {
  const tabKeys = keys.filter(
    (key): key is HomeBarItemId => key !== IN_MORE && key !== HIDDEN_SPLIT
  )
  return reorderHomeTabs(config, tabKeys)
}
type SheetProps = {
  config: HomeTabConfig
  active: HomeTabId
  bottomInset: number
  badges: HomeTabBadges
  showArtifacts: boolean
  onOpen: OpenItem
  onClose: () => void
}

export function HomeMoreSheet({
  visible,
  config,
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
  onRailPreview: ((config: HomeTabConfig | null) => void) | null
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const [frozen, setFrozen] = useState<Pick<SheetProps, 'badges' | 'showArtifacts'> | null>(null)
  // Settled as the sheet starts to rise: a later answer would move the rows, so it waits for the next time.
  const [listsArtifacts, setListsArtifacts] = useState<boolean | null>(null)
  if (visible && listsArtifacts === null) {
    setListsArtifacts(showArtifacts)
  }
  const previewRef = useRef<PreviewHandle>(null)
  const previewBelow = useCallback((next: HomeTabConfig | null) => {
    previewRef.current?.show(next)
  }, [])

  // Stabilize badges object identity on primitive counts so background clock ticks never jitter the list.
  const bFeed = badges.feed ?? 0
  const bRecent = badges.recent ?? 0
  const bFolders = badges.folders ?? 0
  const bAgents = badges.agents ?? 0
  const bBots = badges.bots ?? 0
  const bActivity = badges.activity ?? 0
  const stableBadges = useMemo<HomeTabBadges>(
    () => ({
      feed: bFeed,
      recent: bRecent,
      folders: bFolders,
      agents: bAgents,
      bots: bBots,
      activity: bActivity
    }),
    [bFeed, bRecent, bFolders, bAgents, bBots, bActivity]
  )

  return (
    <BottomDrawer
      visible={visible}
      onClose={onClose}
      onAfterClose={() => {
        setFrozen(null)
        setListsArtifacts(null)
        onAfterClose()
      }}
      fillAvailable
      contentScrollable={false}
      dragContentToDismiss={false}
      footer={
        onRailPreview ? undefined : (
          <PreviewTabBar
            ref={previewRef}
            config={config}
            active={active}
            bottomInset={bottomInset}
            badges={stableBadges}
            showArtifacts={showArtifacts}
            moreOpen={visible}
            onOpen={onOpen}
            onClose={onClose}
          />
        )
      }
    >
      <View style={styles.fill}>
        <SheetHeader
          title={t('home.tabs.more', 'More')}
          leading={
            isDefaultHomeTabConfig(config)
              ? undefined
              : {
                  label: t('home.more.resetOrder', 'Reset'),
                  symbol: 'reset',
                  onPress: () => resetHomeTabConfig()
                }
          }
          trailing={{ label: t('common.done', 'Done'), symbol: 'check', onPress: onClose }}
        />
        <MoreBody
          config={config}
          active={active}
          badges={frozen?.badges ?? stableBadges}
          showArtifacts={frozen?.showArtifacts ?? listsArtifacts ?? showArtifacts}
          onFreeze={setFrozen}
          onPreview={onRailPreview ?? previewBelow}
          onOpen={onOpen}
        />
      </View>
    </BottomDrawer>
  )
}

const MoreBody = memo(function MoreBody({
  config,
  active,
  badges,
  showArtifacts,
  onFreeze,
  onPreview,
  onOpen
}: Omit<SheetProps, 'bottomInset' | 'onClose'> & {
  onFreeze: (frozen: Pick<SheetProps, 'badges' | 'showArtifacts'> | null) => void
  onPreview: (config: HomeTabConfig | null) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const labels = useHomeTabLabels()
  const scrollRef = useAnimatedRef<Animated.ScrollView>()
  const scrollOffsetY = useSharedValue(0)
  const scrollContentHeight = useSharedValue(0)
  const onScroll = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollOffsetY.value = event.contentOffset.y
    }
  })

  const liveSnapshotRef = useRef({ badges, showArtifacts })
  const configRef = useRef(config)
  useLayoutEffect(() => {
    liveSnapshotRef.current = { badges, showArtifacts }
  }, [badges, showArtifacts])
  useLayoutEffect(() => {
    configRef.current = config
  }, [config])

  const hiddenSet = useMemo(() => new Set<HomeBarItemId>(config.hidden), [config.hidden])

  const saveConfig = useCallback(
    (next: HomeTabConfig) => {
      setHomeTabConfig(next, () => {
        Alert.alert(t('home.more.saveFailed', 'Could not save tab order. Previous order restored.'))
      })
    },
    [t]
  )

  const entries = useMemo<Entry[]>(() => {
    const visible = config.order.filter(
      (id) => !hiddenSet.has(id) && (id !== 'artifacts' || showArtifacts)
    )
    // Keep configured hidden items visible in the editor even when temporarily unavailable.
    const hidden = config.order.filter((id) => hiddenSet.has(id))
    const out: Entry[] = [
      ...visible.slice(0, config.barSlots),
      IN_MORE,
      ...visible.slice(config.barSlots)
    ]
    if (hidden.length > 0) {
      out.push(HIDDEN_SPLIT, ...hidden)
    }
    return out
  }, [config.barSlots, config.order, hiddenSet, showArtifacts])

  const canMove = useCallback(
    (entry: Entry) => isTabEntry(entry) && !hiddenSet.has(entry),
    [hiddenSet]
  )

  const onDragActiveChange = useCallback(
    (dragging: boolean) => {
      onFreeze(dragging ? liveSnapshotRef.current : null)
      setDragReorderScrollEnabled(scrollRef, !dragging)
      if (!dragging) {
        onPreview(null)
      }
    },
    [onFreeze, onPreview, scrollRef]
  )

  const handleDragOrderChange = useCallback(
    (keys: string[]) => onPreview(reorderKeys(configRef.current, keys)),
    [onPreview]
  )

  const handleReorder = useCallback(
    (keys: string[]) => {
      saveConfig(reorderKeys(configRef.current, keys))
    },
    [saveConfig]
  )

  const handleToggleVisibility = useCallback(
    (id: HomeBarItemId) => {
      const result = toggleHomeTabHidden(configRef.current, id)
      if (result.blocked === 'last_visible_inline_tab') {
        Alert.alert(
          t('home.more.cannotHideTitle', 'Cannot hide tab'),
          t('home.more.cannotHideBody', 'Keep at least one Home tab visible.')
        )
        return
      }
      saveConfig(result.config)
    },
    [saveConfig, t]
  )

  const renderTabRow = (id: HomeBarItemId) => {
    const Icon = HOME_TAB_ICONS[id]
    const hidden = hiddenSet.has(id)
    const badge = badges[id] ?? 0
    return (
      <ListRow
        key={id}
        title={labels[id]}
        leading={
          <Icon
            size={21}
            color={hidden ? colors.textMuted : colors.textPrimary}
            active={id === active && !hidden}
          />
        }
        value={
          hidden ? t('home.more.hiddenValue', 'Hidden') : badge > 0 ? String(badge) : undefined
        }
        valueColor={hidden ? colors.textMuted : undefined}
        accessory={
          <Pressable
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={
              hidden
                ? t('home.more.showTab', 'Show {{name}}', { name: labels[id] })
                : t('home.more.hideTab', 'Hide {{name}}', { name: labels[id] })
            }
            onPress={() => handleToggleVisibility(id)}
            style={styles.eyeButton}
          >
            {hidden ? (
              <EyeOff size={18} color={colors.textMuted} />
            ) : (
              <Eye size={18} color={colors.textSecondary} />
            )}
          </Pressable>
        }
        onPress={hidden ? undefined : () => onOpen(id)}
      />
    )
  }

  return (
    <Animated.ScrollView
      ref={scrollRef}
      style={styles.fill}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      onScroll={onScroll}
      scrollEventThrottle={16}
      onContentSizeChange={(_width, height) => {
        scrollContentHeight.value = height
      }}
    >
      <Text style={styles.explainer}>
        {t(
          'home.more.reorderExplainerSlots',
          'Drag to reorder. The top {{count}} show in your tab bar. Tap the eye to show or hide.',
          { count: config.barSlots }
        )}
      </Text>
      <ListGroup separatorInset={LIST_LEADING_INSET}>
        <DragReorderList
          items={entries}
          itemKey={entryKey}
          canMove={canMove}
          fixedRowsHoldSlots
          rowHeight={MORE_ROW_HEIGHT}
          separatorInset={LIST_LEADING_INSET}
          scrollRef={scrollRef}
          scrollOffsetY={scrollOffsetY}
          scrollContentHeight={scrollContentHeight}
          onDragActiveChange={onDragActiveChange}
          onDragOrderChange={handleDragOrderChange}
          onReorder={handleReorder}
          renderRow={(entry) =>
            entry === IN_MORE ? (
              <View style={styles.split}>
                <Text style={styles.splitLabel} accessibilityRole="header">
                  {t('home.more.inMore', 'In More')}
                </Text>
              </View>
            ) : entry === HIDDEN_SPLIT ? (
              <View style={styles.split}>
                <Text style={styles.splitLabel} accessibilityRole="header">
                  {t('home.more.hiddenSection', 'Hidden')}
                </Text>
              </View>
            ) : (
              renderTabRow(entry)
            )
          }
        />
      </ListGroup>
      <ListGroup separatorInset={LIST_LEADING_INSET}>
        {ANNOUNCEMENTS.length > 0 ? (
          <ListRow
            title={t('whatsNew.title', 'What’s new')}
            leading={<Megaphone size={21} color={colors.textPrimary} strokeWidth={1.6} />}
            onPress={() => onOpen('whatsNew')}
          />
        ) : null}
        {!isDefaultHomeTabConfig(config) ? (
          <ListRow
            title={t('home.more.resetOrder', 'Reset')}
            leading={<RotateCcw size={20} color={colors.textPrimary} strokeWidth={1.6} />}
            onPress={() => resetHomeTabConfig()}
          />
        ) : null}
        <ListRow
          title={t('home.more.settings', 'Settings')}
          leading={<Settings size={21} color={colors.textPrimary} strokeWidth={1.6} />}
          onPress={() => onOpen('settings')}
        />
      </ListGroup>
    </Animated.ScrollView>
  )
})

type PreviewHandle = { show: (config: HomeTabConfig | null) => void }

function PreviewTabBar({
  ref,
  config,
  active,
  bottomInset,
  badges,
  showArtifacts,
  moreOpen,
  onOpen,
  onClose
}: Pick<
  SheetProps,
  'config' | 'active' | 'bottomInset' | 'badges' | 'showArtifacts' | 'onOpen' | 'onClose'
> & {
  moreOpen: boolean
  ref: Ref<PreviewHandle>
}) {
  const [dragged, setDragged] = useState<HomeTabConfig | null>(null)
  useImperativeHandle(ref, () => ({ show: setDragged }), [])
  return (
    <MobileHomeTabBar
      config={dragged ?? config}
      active={active}
      bottomInset={bottomInset}
      badges={badges}
      showArtifacts={showArtifacts}
      moreOpen={moreOpen}
      onSelect={onOpen}
      onMore={onClose}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  fill: { flex: 1, minHeight: 0 },
  content: { gap: spacing.md, paddingBottom: spacing.lg },
  explainer: {
    ...type.sectionHeader,
    color: colors.textSecondary,
    textAlign: 'center',
    paddingHorizontal: spacing.md
  },
  eyeButton: {
    width: 30,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center'
  },
  split: {
    height: MORE_ROW_HEIGHT,
    justifyContent: 'flex-end',
    backgroundColor: colors.sheetSurface,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xs
  },
  splitLabel: { ...type.sectionHeader, color: colors.textSecondary }
}))
