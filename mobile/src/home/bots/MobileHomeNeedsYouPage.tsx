import { ChevronLeft } from 'lucide-react-native'
import {
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { FlatList, Keyboard, Platform, Pressable, Text, View } from 'react-native'
import type { HostInstance, ListRenderItemInfo } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import { MobileBotFaceIcon } from '../../components/icons/MobileBotFaceIcon'
import { OptionPager, useOptionPager } from '../../components/bottom-drawer/BottomDrawer'
import { CountBadge } from '../../components/feedback/CountBadge'
import { MobileNoMatchState, MobileStateView } from '../../components/feedback/MobileStateView'
import { ListMoves } from '../../components/motion/ListMoves'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NAV_BAR_BUTTON_SIZE, NAV_BAR_ICON_SIZE } from '../../components/nav-bar/NavBarButton'
import { useSecondTabTap } from '../../components/nav-bar/second-tab-tap'
import { ListFoldContext } from '../../layout/list-fold'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { useBackClaim } from '../../navigation/use-back-claim'
import { pressedStyle, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileHomeBotsBottomBar } from '../tabs/MobileHomeBotsBottomBar'
import { useHeldListOrder, useOrderHold } from '../tabs/use-list-order-hold'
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
import { dragDismissesKeyboard } from '../../platform/keyboard/drag-dismisses-keyboard'
import { SearchScroll } from '../../components/list/SearchScroll'

type NeedsYouTab = {
  active: boolean
  screenFocused?: boolean
  bottomInset: number
  onOpenBot: (row: HomeBotRow, paneKey?: string) => void
  onSubViewOpenChange?: (open: boolean) => void
}

type NeedsYouOpts = {
  allowed: boolean
  listedRows: readonly HomeBotRow[]
  folders: readonly HomeBotFolder[]
  asks: ReadonlyMap<string, HomeBotAskLine>
  askCount: number
  askingBotIds: ReadonlySet<string>
  pins: { places: HomeBotPlaces; onPin: HomeBotPinHandlers }
  barHeight: number
  onBarHeight: (height: number) => void
}

const TRAILING_EDGE_INSET = (NAV_BAR_BUTTON_SIZE - NAV_BAR_ICON_SIZE) / 2
const OVERLAY_SELECTOR = '[aria-modal="true"], [role="dialog"], [role="menu"], [role="menuitem"]'
const EDITABLE_SELECTOR = 'input, textarea, [contenteditable="true"]'
const rowKey = (row: HomeBotRow) => row.key

function focusNode(node: HostInstance | null): void {
  if (node && typeof HTMLElement !== 'undefined' && node instanceof HTMLElement) {
    node.focus({ preventScroll: true })
  } else {
    node?.focus()
  }
}

function useNeedsYouWebEscape(screenActive: boolean, onClear: () => void, onClose: () => void) {
  useEffect(() => {
    if (Platform.OS !== 'web' || !screenActive || typeof window === 'undefined') {
      return
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.isComposing ||
        (typeof document !== 'undefined' && document.querySelector(OVERLAY_SELECTOR) !== null)
      ) {
        return
      }
      event.preventDefault()
      const field = event.target instanceof HTMLElement && event.target.closest(EDITABLE_SELECTOR)
      if (field instanceof HTMLElement) {
        if ('value' in field && typeof field.value === 'string' && field.value !== '') {
          onClear()
        }
        field.blur()
        return
      }
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [screenActive, onClear, onClose])
}

/** Lifecycle hook for pushed Needs you list: pager, Back claim, return focus, and home wrapper. */
export function useNeedsYouFullList(tab: NeedsYouTab, opts: NeedsYouOpts) {
  const styles = useThemedStyles(stylesSheet)
  const mainRef = useRef<HostInstance>(null)
  const viewAllRef = useRef<HostInstance>(null)
  const needsYouHeadingRef = useRef<HostInstance>(null)
  const allBotsHeadingRef = useRef<HostInstance>(null)
  const restoreRef = useRef(false)
  const pager = useOptionPager<'needsYou'>()
  const { page: pagerPage, open: openPager, close: closePager, forget: forgetPager } = pager
  const isOpen = pagerPage === 'needsYou'
  const { active, onSubViewOpenChange } = tab
  const { allowed, listedRows, asks, pins } = opts
  const { places } = pins
  const openFullList = useCallback(() => {
    Keyboard.dismiss()
    openPager('needsYou')
  }, [openPager])
  const closeFullList = useCallback(() => {
    Keyboard.dismiss()
    restoreRef.current = true
    closePager()
  }, [closePager])
  useEffect(() => {
    onSubViewOpenChange?.(isOpen)
    if (isOpen && !allowed) {
      restoreRef.current = false
      forgetPager()
    }
    return () => onSubViewOpenChange?.(false)
  }, [allowed, isOpen, onSubViewOpenChange, forgetPager])
  useEffect(() => {
    if (isOpen || !restoreRef.current) {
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
    const frame = requestAnimationFrame(() => focusNode(node))
    return () => cancelAnimationFrame(frame)
  }, [isOpen, listedRows, asks, places])
  const listAway = useContext(ListFoldContext)?.folded === true
  const screenActive = active && !listAway && tab.screenFocused !== false
  useBackClaim(
    screenActive && isOpen
      ? () => {
          closeFullList()
          return true
        }
      : null
  )
  useSecondTabTap(isOpen ? closeFullList : null)
  const page = isOpen ? <NeedsYouFullPage tab={tab} opts={opts} onClose={closeFullList} /> : null
  const wrap = (main: ReactNode) => (
    <OptionPager
      pager={pager}
      fill
      main={
        <View
          ref={mainRef}
          tabIndex={-1}
          style={styles.fill}
          accessibilityElementsHidden={isOpen}
          importantForAccessibility={isOpen ? 'no-hide-descendants' : 'auto'}
        >
          {main}
        </View>
      }
      page={page}
    />
  )
  return {
    isOpen,
    wrap,
    listProps: {
      onViewAllNeedsYou: openFullList,
      needsYouCovered: isOpen,
      viewAllRef,
      needsYouHeadingRef,
      allBotsHeadingRef
    }
  }
}

function NeedsYouFullPage({
  tab,
  opts,
  onClose
}: {
  tab: NeedsYouTab
  opts: NeedsYouOpts
  onClose: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const [query, setQuery] = useState('')
  const backRef = useRef<HostInstance>(null)
  const swipeRef = useRef(false)
  const list = useRef<FlatList<HomeBotRow>>(null)
  const { active, bottomInset, onOpenBot } = tab
  const { listedRows, folders, asks, askCount, askingBotIds, pins, barHeight, onBarHeight } = opts
  const { places, onPin } = pins
  const listAway = useContext(ListFoldContext)?.folded === true
  const screenActive = active && !listAway && tab.screenFocused !== false
  const clearQuery = useCallback(() => setQuery(''), [])
  useEffect(() => {
    const frame = requestAnimationFrame(() => focusNode(backRef.current))
    return () => cancelAnimationFrame(frame)
  }, [])
  useNeedsYouWebEscape(screenActive, clearQuery, onClose)
  const { asking, pinnedAsks } = useMemo(
    () => collectUnpinnedAskingBots(listedRows, asks, places),
    [listedRows, asks, places]
  )
  const filtered = useMemo(
    () => filterNeedsYouRows(asking, asks, query, folders),
    [asking, asks, query, folders]
  )
  const orderHold = useOrderHold(screenActive && filtered.length > 0)
  const rows = useHeldListOrder(filtered, rowKey, orderHold.holding)
  const duplicateNames = useMemo(() => sameNameKeys(listedRows), [listedRows])
  const unpinnedAskCount = askCount - pinnedAsks
  const fullSearchable = active && asking.length > 0
  useEffect(() => {
    if (active && asking.length === 0) {
      onBarHeight(0)
    }
  }, [active, asking.length, onBarHeight])
  const listStyle = [
    { flexGrow: 1, paddingBottom: fullSearchable ? barHeight + spacing.sm : bottomInset },
    isWideLayout && {
      maxWidth: contentMaxWidth,
      width: '100%' as const,
      alignSelf: 'center' as const
    }
  ]
  const edgeSwipeBack = useMemo(
    () =>
      Gesture.Pan()
        .runOnJS(true)
        .enabled(Platform.OS !== 'web')
        .activeOffsetX(16)
        .failOffsetY([-12, 12])
        .onBegin((event) => {
          swipeRef.current = event.x <= 40
        })
        .onFinalize((event, ok) => {
          if (swipeRef.current && ok && (event.translationX > 64 || event.velocityX > 400)) {
            onClose()
          }
          swipeRef.current = false
        }),
    [onClose]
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
  return (
    <GestureDetector gesture={edgeSwipeBack}>
      <View style={styles.fullPage} onAccessibilityEscape={onClose}>
        <NavBar
          grouped
          leading={
            <Pressable
              ref={backRef}
              accessibilityRole="button"
              accessibilityLabel={t('bots.shared.back', 'Back to bots')}
              onPress={onClose}
              style={({ pressed }) => [styles.backButton, pressed && pressedStyle]}
            >
              <ChevronLeft size={24} color={colors.accentBlue} />
              <Text style={styles.backText} numberOfLines={1}>
                {t('bots.shared.backLabel', 'Bots')}
              </Text>
            </Pressable>
          }
          center={
            <Text
              accessibilityRole="header"
              accessibilityLabel={headerLabel}
              style={styles.fullTitle}
              numberOfLines={1}
            >
              {copy.title}
            </Text>
          }
          trailing={
            unpinnedAskCount > 0 ? (
              <View
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                aria-hidden
                style={styles.trailingBadge}
              >
                <CountBadge count={unpinnedAskCount} />
              </View>
            ) : null
          }
        />
        {asking.length === 0 ? (
          <MobileStateView
            icon={MobileBotFaceIcon}
            title={t('home.feed.nothingNeedsYou', 'Nothing needs you')}
            action={{ label: t('bots.shared.backToBots', 'Back to bots'), onPress: onClose }}
            bottomInset={bottomInset}
          />
        ) : (
          <>
            <FlatList<HomeBotRow>
              ref={list}
              {...orderHold.scrollProps}
              data={rows}
              keyExtractor={rowKey}
              renderItem={renderRow}
              contentContainerStyle={listStyle}
              keyboardShouldPersistTaps="handled"
              {...dragDismissesKeyboard()}
              // Inside the list, so it stays mounted and comes back to its place.
              ListEmptyComponent={<MobileNoMatchState onClear={clearQuery} />}
              initialNumToRender={12}
              maxToRenderPerBatch={10}
              windowSize={5}
              removeClippedSubviews={false}
            />
            <ListMoves data={query.trim() === '' ? rows : undefined} />
          </>
        )}
        <SearchScroll query={query} list={list} />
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
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  fill: { flex: 1 },
  fullPage: { flex: 1, backgroundColor: colors.groupedPage },
  backButton: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.xxs },
  backText: { ...type.navAction, color: colors.accentBlue, flexShrink: 1 },
  fullTitle: { ...type.navTitle, color: colors.textPrimary, flexShrink: 1 },
  trailingBadge: { marginRight: TRAILING_EDGE_INSET }
}))
