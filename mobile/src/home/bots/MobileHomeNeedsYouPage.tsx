import { ChevronLeft } from 'lucide-react-native'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FlatList, Keyboard, Platform, Pressable, Text, View } from 'react-native'
import type { HostInstance, ListRenderItemInfo } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { MobileBotFaceIcon } from '../../components/icons/MobileBotFaceIcon'
import { OptionPager, useOptionPager } from '../../components/bottom-drawer/BottomDrawer'
import { CountBadge } from '../../components/feedback/CountBadge'
import { MobileNoMatchState, MobileStateView } from '../../components/feedback/MobileStateView'
import { NavBar } from '../../components/nav-bar/NavBar'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { useBackClaim } from '../../navigation/use-back-claim'
import { pressedStyle, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileHomeBotsBottomBar } from '../tabs/MobileHomeBotsBottomBar'
import type { HomeBotFolder } from './home-bot-folders'
import type { HomeBotPlaces } from './home-bot-pins'
import type { HomeBotRow } from './home-bot-rows'
import { botFaceState } from './MobileHomeBotFace'
import { MobileHomeBotListRow, type HomeBotAskLine } from './MobileHomeBotListRow'
import { sameNameKeys } from './MobileHomeBotRow'
import {
  collectUnpinnedAskingBots,
  filterNeedsYouRows,
  needsYouCountLabels,
  needsYouReturnFocusTarget
} from './needs-you-preview'
import type { HomeBotPinHandlers } from './use-home-bot-pins'

const EMPTY_KEYS: ReadonlySet<string> = new Set()
const rowKey = (row: HomeBotRow) => row.key

/** Pushed full Needs you list state, focus/Back/gesture wiring, search bar, and rendered page. */
export function useNeedsYouFullList(
  tab: {
    active: boolean
    screenFocused?: boolean
    bottomInset: number
    onOpenBot: (row: HomeBotRow, paneKey?: string) => void
    onSubViewOpenChange?: (open: boolean) => void
  },
  opts: {
    allowed: boolean
    query: string
    onQueryChange: (q: string) => void
    listedRows: readonly HomeBotRow[]
    folders: readonly HomeBotFolder[]
    asks: ReadonlyMap<string, HomeBotAskLine>
    askCount: number
    askingBotIds: ReadonlySet<string>
    pins: { places: HomeBotPlaces; onPin: HomeBotPinHandlers }
    searchable: boolean
    barHeight: number
    onBarHeight: (height: number) => void
  }
) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const [query, setQuery] = useState('')
  const mainRef = useRef<HostInstance>(null)
  const viewAllRef = useRef<HostInstance>(null)
  const needsYouHeadingRef = useRef<HostInstance>(null)
  const allBotsHeadingRef = useRef<HostInstance>(null)
  const swipeRef = useRef(false)
  const restoreRef = useRef(false)
  const pager = useOptionPager<'needsYou'>()
  const open = pager.page === 'needsYou'
  const { active, onOpenBot, onSubViewOpenChange } = tab
  const { allowed, listedRows, folders, asks, askingBotIds, pins, onBarHeight } = opts
  const { places, onPin } = pins
  const fullList = useMemo(
    () => (open ? collectUnpinnedAskingBots(listedRows, asks, places) : null),
    [open, listedRows, asks, places]
  )
  const asking = fullList?.asking ?? []
  const filtered = useMemo(
    () => (fullList ? filterNeedsYouRows(fullList.asking, asks, query, folders) : []),
    [fullList, asks, query, folders]
  )
  const duplicateNames = useMemo(
    () => (open ? sameNameKeys(listedRows) : EMPTY_KEYS),
    [open, listedRows]
  )
  const unpinnedAskCount = opts.askCount - (fullList?.pinnedAsks ?? 0)
  const fullSearchable = active && open && asking.length > 0
  const hasBar = open ? fullSearchable : opts.searchable
  const listStyle = [
    { paddingBottom: hasBar ? opts.barHeight + spacing.sm : tab.bottomInset },
    isWideLayout && {
      maxWidth: contentMaxWidth,
      width: '100%' as const,
      alignSelf: 'center' as const
    }
  ]
  const openFullList = useCallback(() => {
    Keyboard.dismiss()
    setQuery('')
    pager.open('needsYou')
  }, [pager])
  const closeFullList = useCallback(() => {
    Keyboard.dismiss()
    restoreRef.current = true
    pager.closeThen(() => setQuery(''))
  }, [pager])
  useEffect(() => {
    onSubViewOpenChange?.(open)
    if (open && !allowed) {
      restoreRef.current = false
      pager.forget()
    }
    if (!hasBar) {
      onBarHeight(0)
    }
    return () => onSubViewOpenChange?.(false)
  }, [allowed, open, hasBar, onBarHeight, onSubViewOpenChange, pager])
  useEffect(() => {
    if (open || !restoreRef.current) {
      return
    }
    restoreRef.current = false
    const live = collectUnpinnedAskingBots(listedRows, asks, places).asking.length
    const target = needsYouReturnFocusTarget(live, allBotsHeadingRef.current !== null)
    const node = {
      viewAll: viewAllRef,
      needsYouHeading: needsYouHeadingRef,
      allBotsHeading: allBotsHeadingRef,
      tabHeader: mainRef
    }[target].current
    const frame = requestAnimationFrame(() => {
      if (node && typeof HTMLElement !== 'undefined' && node instanceof HTMLElement) {
        node.focus({ preventScroll: true })
      } else {
        node?.focus()
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [open, listedRows, asks, places])
  const screenActive = active && tab.screenFocused !== false
  useBackClaim(
    screenActive && open
      ? () => {
          closeFullList()
          return true
        }
      : null
  )
  const edgeSwipeBack = useMemo(
    () =>
      Gesture.Pan()
        .runOnJS(true)
        .enabled(Platform.OS !== 'web' && open)
        .activeOffsetX(16)
        .failOffsetY([-12, 12])
        .onBegin((event) => {
          swipeRef.current = event.x <= 40
        })
        .onFinalize((event, ok) => {
          if (swipeRef.current && ok && (event.translationX > 64 || event.velocityX > 400)) {
            closeFullList()
          }
          swipeRef.current = false
        }),
    [open, closeFullList]
  )
  const renderRow = useCallback(
    ({ item }: ListRenderItemInfo<HomeBotRow>) => (
      <MobileHomeBotListRow
        row={item}
        state={botFaceState(item, askingBotIds)}
        ask={asks.get(item.key)}
        nameComputer={duplicateNames.has(item.key)}
        place={places.get(item.key)}
        onPin={onPin}
        onOpen={onOpenBot}
      />
    ),
    [askingBotIds, asks, duplicateNames, places, onPin, onOpenBot]
  )
  const copy = needsYouCountLabels(unpinnedAskCount, asking.length, t)
  const headerLabel = unpinnedAskCount > 0 ? `${copy.title}, ${copy.summary}` : copy.title
  const page = open ? (
    <GestureDetector gesture={edgeSwipeBack}>
      <View style={styles.fullPage} onAccessibilityEscape={closeFullList}>
        <NavBar
          grouped
          leading={
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('bots.shared.back', 'Back to bots')}
              onPress={closeFullList}
              style={({ pressed }) => [styles.backButton, pressed && pressedStyle]}
            >
              <ChevronLeft size={24} color={colors.accentBlue} />
              <Text style={styles.backText} numberOfLines={1}>
                {t('bots.shared.backLabel', 'Bots')}
              </Text>
            </Pressable>
          }
          center={
            <View
              accessible
              accessibilityRole="header"
              accessibilityLabel={headerLabel}
              style={styles.fullTitleRow}
            >
              <Text style={styles.fullTitle} numberOfLines={1}>
                {copy.title}
              </Text>
              <CountBadge count={unpinnedAskCount} />
            </View>
          }
        />
        {asking.length === 0 ? (
          <MobileStateView
            icon={MobileBotFaceIcon}
            title={t('home.feed.nothingNeedsYou', 'Nothing needs you')}
            action={{ label: t('bots.shared.backToBots', 'Back to bots'), onPress: closeFullList }}
            bottomInset={tab.bottomInset}
          />
        ) : filtered.length === 0 && query.trim() !== '' ? (
          <MobileNoMatchState
            onClear={() => setQuery('')}
            bottomInset={fullSearchable ? opts.barHeight : tab.bottomInset}
          />
        ) : (
          <FlatList<HomeBotRow>
            data={filtered}
            keyExtractor={rowKey}
            renderItem={renderRow}
            contentContainerStyle={listStyle}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            initialNumToRender={12}
            maxToRenderPerBatch={10}
            windowSize={5}
            removeClippedSubviews={false}
          />
        )}
        {fullSearchable ? (
          <MobileHomeBotsBottomBar
            query={query}
            onQueryChange={setQuery}
            placeholder={t('home.bots.searchNeedsYou', 'Search needs you')}
            onCoveredHeightChange={onBarHeight}
          />
        ) : null}
      </View>
    </GestureDetector>
  ) : null
  const wrap = (main: ReactNode) => (
    <OptionPager
      pager={pager}
      fill
      main={
        <View
          ref={mainRef}
          tabIndex={-1}
          style={styles.fill}
          accessibilityElementsHidden={open}
          importantForAccessibility={open ? 'no-hide-descendants' : 'auto'}
        >
          {main}
          {opts.searchable && !open ? (
            <MobileHomeBotsBottomBar
              query={opts.query}
              onQueryChange={opts.onQueryChange}
              onCoveredHeightChange={onBarHeight}
            />
          ) : null}
        </View>
      }
      page={page}
    />
  )
  return {
    listStyle,
    wrap,
    listProps: {
      onViewAllNeedsYou: openFullList,
      viewAllRef,
      needsYouHeadingRef,
      allBotsHeadingRef
    }
  }
}

const stylesSheet = themedStyleSheet((colors) => ({
  fill: { flex: 1 },
  fullPage: { flex: 1, backgroundColor: colors.groupedPage },
  backButton: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.xxs },
  backText: { ...type.navAction, color: colors.accentBlue, flexShrink: 1 },
  fullTitleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xsm, maxWidth: '100%' },
  fullTitle: { ...type.navTitle, color: colors.textPrimary, flexShrink: 1 }
}))
