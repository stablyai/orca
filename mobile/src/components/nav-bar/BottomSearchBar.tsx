import { useContext, useEffect, useId, useRef, useState, type ComponentType } from 'react'
import {
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type HostInstance,
  type TextInputInstance,
  type ViewProps,
  type ViewStyle
} from 'react-native'
import { requireNativeViewManager } from 'expo-modules-core'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { X } from 'lucide-react-native'
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import { hexToRgb } from '#shared/color/rgba-contrast'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useKeyboardLeaving } from '../../platform/keyboard/keyboard-leaving'
import { useWindowBottomKeyboardHeight } from '../../platform/keyboard/use-window-bottom-keyboard-height'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useNavRailHasRoom } from '../../layout/nav-rail'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { useBackClaim } from '../../navigation/use-back-claim'
import { hostOs } from '../../platform/host-os'
import { feedback, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { BOTTOM_DRAWER_EASING } from '../bottom-drawer/bottom-drawer-constants'
import { MotionView } from '../motion/css-transition'
import { useKeyboardFollow, useRaisedByKeyboard } from '../motion/keyboard-follow'
import { MobileSearchField } from '../controls/MobileSearchField'
import { useMobileDictationClearance } from '../../dictation/mobile-dictation-host-context'
import { useRouteShown } from '../../navigation/route-shown'
import { MENU_SHADOW } from '../../ui/theme/ui-theme'
import { TabBarHeightContext } from './above-tab-bar'
import { RailSearchBar } from './RailSearchBar'
import { useSecondTabTap } from './second-tab-tap'

/** The fade over the field: part of the covered height, but only the page shows in it. */
export const BOTTOM_SEARCH_BAR_FADE = 36
const SearchShortcutView =
  Platform.OS === 'ios'
    ? requireNativeViewManager<ViewProps & { onDismissSearch?: () => void }>(
        'OrcaMobileWebShell',
        'OrcaSearchShortcutView'
      )
    : null
const BUTTON_SIZE = 44
const BAR_INSET = spacing.md

/** The bar's height at rest, for what floats over a page that draws one. */
export const bottomSearchBarHeight = (bottomInset: number) =>
  BOTTOM_SEARCH_BAR_FADE + BUTTON_SIZE + Math.max(bottomInset, spacing.lg)
const LEADING_SLIDE_MS = 220
const LIGHT_RIM = 'inset 0px 1px 0px #ffffff, inset 0px 0px 0px 1px rgba(255, 255, 255, 0.9)'

function transparentColor(color: string): string {
  if (color.startsWith('#')) {
    const [r, g, b] = hexToRgb(color)
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return `rgba(${r}, ${g}, ${b}, 0)`
    }
  }
  return 'transparent'
}

type IconProps = { size?: number; color?: string; strokeWidth?: number }

type BarButton = {
  icon: ComponentType<IconProps>
  accessibilityLabel: string
  onPress: () => void
  /** A hold offers more; its hint tells a screen reader what. */
  onLongPress?: () => void
  accessibilityHint?: string
  disabled?: boolean
  /** A filter is applied: the button lights up and shows the count. */
  badge?: number
  /** A primary drawn like the filter button instead of filled, e.g. Tasks' New issue. */
  plain?: boolean
}

export type BottomSearchBarProps = {
  value: string
  onChangeText: (text: string) => void
  placeholder: string
  /** Bottom safe-area inset of the screen. */
  bottomInset: number
  /** The container already ends above the navigation bar, e.g. Automations' padded screen. */
  aboveNavigationBar?: boolean
  /** Usually filters or view options. Hidden while searching. */
  leading?: BarButton
  /** Filters that narrow a search, e.g. Tasks': the leading button returns once the keyboard is down. */
  leadingWithSearch?: boolean
  /** The screen's primary action, e.g. New workspace. Gives way to Close while searching. */
  primary?: BarButton
  /** How much of the screen's bottom the bar and keyboard cover; lists and empty states pad by it. */
  onCoveredHeightChange?: (height: number) => void
  /** For screens that search on Return rather than as you type. */
  onSubmitEditing?: () => void
  autoFocus?: boolean
  searchShortcutPage?: boolean
  onFocus?: () => void
  onBlur?: () => void
  /** Close's way out of search, e.g. back to a preset query; defaults to emptying the field. */
  onClear?: () => void
  /** Whether the field holds a search; defaults to non-empty text. False for a seeded default query. */
  hasSearch?: boolean
  editable?: boolean
  accessibilityLabel?: string
  /** Pinned under a sheet's page: the sheet insets its sides and rides the keyboard, and the fade is the sheet's colour. */
  inSheet?: boolean
  /** On a sheet's page drawn as a screen, which lifts nothing: the room that screen keeps under the bar. */
  roomBelow?: number
  /** Over a grouped page (grey under white groups): the fade is the page's grey. */
  grouped?: boolean
  /** True while kept mounted inside a display:none container (e.g. collapsed embedded sidebar). */
  hidden?: boolean
  /** Emphasize the field and buttons over a grouped background, as on Feed. */
  prominent?: boolean
  /** The list above is a centred column on a wide screen, which the field keeps to. */
  inColumn?: boolean
}

export type SearchBarProps = BottomSearchBarProps & {
  /** Close was pressed. */
  onClosed?: () => void
}

// Search lives under the thumb on every list screen: a wide field, with a filter button and the primary action beside it.
export function BottomSearchBar(props: BottomSearchBarProps) {
  const inRail = useNavRailHasRoom() && !props.inSheet
  return inRail ? <RailSearchBar {...props} Bar={SearchBar} /> : <SearchBar {...props} />
}

function SearchBar({
  value,
  onChangeText,
  placeholder,
  bottomInset,
  aboveNavigationBar = false,
  leading,
  leadingWithSearch = false,
  primary,
  onCoveredHeightChange,
  onSubmitEditing,
  onFocus,
  onBlur,
  onClear,
  hasSearch,
  searchShortcutPage,
  editable,
  accessibilityLabel,
  inSheet = false,
  roomBelow,
  grouped = false,
  hidden: hiddenProp = false,
  prominent = false,
  inColumn = false,
  autoFocus = false,
  onClosed
}: SearchBarProps) {
  const { isWideLayout, contentMaxWidth } = useResponsiveLayout()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const routeShown = useRouteShown()
  const hidden = hiddenProp || (!inSheet && !routeShown)
  const barRef = useRef<HostInstance>(null)
  const keyboardHeight = useWindowBottomKeyboardHeight(
    aboveNavigationBar ? 0 : insets.bottom,
    barRef,
    roomBelow !== undefined
  )
  const keyboardUp = keyboardHeight > 0 && !hidden
  const tabBarHeight = useContext(TabBarHeightContext)
  const restingPadding = inSheet ? 0 : Math.max(bottomInset, spacing.lg)
  // The keyboard also covers what is under the bar, such as a tab bar or the room for the home indicator.
  const covered = (roomBelow ?? tabBarHeight) + restingPadding
  const rides = !inSheet || roomBelow !== undefined
  const lift = keyboardUp && rides ? Math.max(0, keyboardHeight - covered + spacing.sm) : 0
  const follow = useKeyboardFollow(lift)
  const fadeId = `bottom-search-bar-fade-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const fadeColor = inSheet ? colors.sheetSurface : grouped ? colors.groupedPage : colors.bgBase
  const searchInputRef = useRef<TextInputInstance>(null)
  const [holdsFocus, setFocused] = useState(false)
  const keyboardLeaving = useKeyboardLeaving()
  const focused = holdsFocus && !keyboardLeaving
  const [barHeight, setBarHeight] = useState(0)
  const [shown, setShown] = useState(true)
  const coveredHeight = barHeight + lift
  useEffect(() => {
    if (barHeight > 0) {
      onCoveredHeightChange?.(coveredHeight)
    }
  }, [barHeight, coveredHeight, onCoveredHeightChange])
  useEffect(() => {
    if (hidden && holdsFocus) {
      searchInputRef.current?.blur()
      setFocused(false)
    }
  }, [hidden, holdsFocus])
  useMobileDictationClearance(hidden || !shown ? 0 : coveredHeight)
  const searching = focused || keyboardUp || (hasSearch ?? value.trim() !== '')
  // Close stays until the bar has come down: iOS's late click at the tapped spot would otherwise hit the primary action that replaced it.
  const raised = useRaisedByKeyboard(keyboardUp)

  const FieldContainer = searchShortcutPage && SearchShortcutView ? SearchShortcutView : View
  const closeSearch = () => {
    if (onClear) {
      onClear()
    } else {
      onChangeText('')
    }
    setFocused(false)
    Keyboard.dismiss()
    onClosed?.()
  }
  useSecondTabTap(searching && !hidden ? closeSearch : null)
  // iOS has no Back button, and its edge swipe leaves the screen, search or not.
  useBackClaim(
    searching && !hidden && hostOs() === 'android'
      ? () => {
          closeSearch()
          return true
        }
      : null
  )

  return (
    <MotionView
      ref={barRef}
      style={[styles.bar, inSheet && styles.barInSheet, { paddingBottom: restingPadding }, follow]}
      onLayout={(event) => {
        // A screen left behind lays out at 0; its list keeps the room, or Back would find it scrolled.
        const { height } = event.nativeEvent.layout
        setShown(height > 0)
        if (height > 0) {
          setBarHeight(height)
        }
      }}
    >
      {/* Solid fill starts at BOTTOM_SEARCH_BAR_FADE; web uses CSS gradient to avoid WebView SVG url(#id) collisions. */}
      {Platform.OS === 'web' ? (
        <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes CSS backgroundImage through to DOM styles; guarded by Platform.OS === 'web'.
            {
              backgroundImage: `linear-gradient(to bottom, ${transparentColor(fadeColor)} 0px, ${fadeColor} ${BOTTOM_SEARCH_BAR_FADE}px, ${fadeColor} 100%)`
            } as ViewStyle
          ]}
        />
      ) : (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Svg width="100%" height={BOTTOM_SEARCH_BAR_FADE}>
            <Defs>
              <LinearGradient id={fadeId} x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={fadeColor} stopOpacity={0} />
                <Stop offset="1" stopColor={fadeColor} stopOpacity={1} />
              </LinearGradient>
            </Defs>
            <Rect width="100%" height={BOTTOM_SEARCH_BAR_FADE} fill={`url(#${fadeId})`} />
          </Svg>
          <View style={[styles.scrimSolid, { backgroundColor: fadeColor }]} />
        </View>
      )}
      <View
        style={[
          styles.row,
          inColumn && isWideLayout && [styles.column, { maxWidth: contentMaxWidth - 2 * BAR_INSET }]
        ]}
      >
        {leading ? (
          <LeadingSlot
            button={leading}
            prominent={prominent}
            hidden={leadingWithSearch ? focused || keyboardUp : searching}
          />
        ) : null}
        <FieldContainer
          style={styles.search}
          {...(FieldContainer === View ? {} : { onDismissSearch: closeSearch })}
        >
          <MobileSearchField
            inputRef={searchInputRef}
            nativeID={searchShortcutPage ? 'orca-global-search' : undefined}
            value={value}
            onChangeText={onChangeText}
            placeholder={placeholder}
            autoFocus={autoFocus}
            onFocus={() => {
              setFocused(true)
              onFocus?.()
            }}
            onBlur={() => {
              setFocused(false)
              onBlur?.()
            }}
            onSubmitEditing={onSubmitEditing}
            // Close beside the field is the one way out; a second X inside it read as the same button.
            showClear={false}
            editable={editable}
            accessibilityLabel={accessibilityLabel}
            style={[styles.field, prominent && styles.prominent]}
          />
        </FieldContainer>
        {searching || raised ? (
          <RoundButton
            button={{
              icon: X,
              accessibilityLabel: t('components.bottomSearchBar.closeSearch', 'Close search'),
              onPress: closeSearch
            }}
            prominent={prominent}
          />
        ) : primary ? (
          <RoundButton button={primary} emphasis={!primary.plain} prominent={prominent} />
        ) : null}
      </View>
    </MotionView>
  )
}

// Folds the leading button's slot away while searching, so the field grows instead of jumping.
function LeadingSlot({
  button,
  hidden,
  prominent
}: {
  button: BarButton
  hidden: boolean
  prominent: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const reducedMotion = useReduceMotion()
  const shown = useSharedValue(hidden ? 0 : 1)
  useEffect(() => {
    shown.value = withTiming(hidden ? 0 : 1, {
      duration: reducedMotion === true ? 0 : LEADING_SLIDE_MS,
      easing: BOTTOM_DRAWER_EASING
    })
  }, [hidden, reducedMotion, shown])
  // The page bundle has no worklet plugin, so web mappers read only the dependency list.
  const slotStyle = useAnimatedStyle(
    () => ({ width: shown.value * (BUTTON_SIZE + spacing.sm), opacity: shown.value }),
    [shown]
  )
  return (
    <Animated.View
      style={[styles.leadingSlot, slotStyle]}
      pointerEvents={hidden ? 'none' : 'auto'}
      aria-hidden={hidden}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}
    >
      <RoundButton button={button} prominent={prominent} />
    </Animated.View>
  )
}

function RoundButton({
  button,
  emphasis = false,
  prominent = false
}: {
  button: BarButton
  emphasis?: boolean
  prominent?: boolean
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { icon: Icon, badge = 0 } = button
  const lit = badge > 0
  return (
    <Pressable
      onPress={button.onPress}
      onLongPress={button.onLongPress}
      accessibilityHint={button.accessibilityHint}
      // A screen reader can't hold a button; it finds the same thing in the actions menu.
      accessibilityActions={
        button.onLongPress && button.accessibilityHint
          ? [{ name: 'longpress', label: button.accessibilityHint }]
          : undefined
      }
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'longpress') {
          button.onLongPress?.()
        }
      }}
      disabled={button.disabled}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={button.accessibilityLabel}
      accessibilityState={{ disabled: button.disabled === true, selected: lit }}
      style={({ pressed }) => [
        styles.button,
        prominent && styles.prominent,
        emphasis && styles.buttonEmphasis,
        lit && styles.buttonLit,
        pressed && styles.pressed
      ]}
    >
      <View style={button.disabled && styles.disabled}>
        <Icon
          size={20}
          color={emphasis ? colors.onCreateActionFill : colors.textPrimary}
          strokeWidth={2.2}
        />
      </View>
      {lit ? (
        <View style={[styles.badge, button.disabled && styles.disabled]}>
          <Text style={styles.badgeText}>{badge}</Text>
        </View>
      ) : null}
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingTop: BOTTOM_SEARCH_BAR_FADE,
    paddingHorizontal: BAR_INSET
  },
  // Overlap 1pt into the gradient's opaque edge to avoid fractional-DPI seams on native Android.
  scrimSolid: {
    flex: 1,
    marginTop: -1
  },
  barInSheet: { paddingHorizontal: 0 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm
  },
  column: { width: '100%', alignSelf: 'center' },
  // The slot carries its own gap, so the row's gap is cancelled once it folds to zero.
  leadingSlot: {
    marginRight: -spacing.sm
  },
  search: {
    flex: 1,
    minWidth: 0
  },
  // The pill wears the round buttons' fill and hairline, so the bar reads as one set.
  field: {
    minHeight: BUTTON_SIZE,
    borderRadius: radii.pill,
    backgroundColor: colors.bgRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.composerBorder
  },
  button: {
    width: BUTTON_SIZE,
    height: BUTTON_SIZE,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bgRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.composerBorder
  },
  // Compiling the rim and border shaders can stall Android's first frame back on Feed.
  prominent:
    Platform.OS === 'android'
      ? { borderWidth: 0, backgroundColor: colors.sheetGroup }
      : scheme === 'dark'
        ? {
            borderColor: 'rgba(255, 255, 255, 0.16)',
            boxShadow: 'inset 0px 1px 0px rgba(255, 255, 255, 0.14)'
          }
        : {
            borderColor: 'rgba(0, 0, 0, 0.06)',
            boxShadow: `${LIGHT_RIM}, ${MENU_SHADOW}`
          },
  buttonEmphasis: {
    backgroundColor: colors.createActionFill,
    borderColor: 'transparent'
  },
  buttonLit: {
    borderColor: colors.textSecondary
  },
  pressed: {
    opacity: feedback.pressedOpacity
  },
  disabled: {
    opacity: feedback.disabledOpacity
  },
  badge: {
    position: 'absolute',
    top: -3,
    right: -3,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentBlue
  },
  badgeText: {
    ...type.badge,
    color: colors.onAccent
  }
}))
