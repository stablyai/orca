import { useEffect, useState, type ComponentType } from 'react'
import { Keyboard, StyleSheet } from 'react-native'
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg'
import { X } from 'lucide-react-native'
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useKeyboardOcclusion } from '../../platform/keyboard/keyboard-occlusion'
import {
  useReduceMotion,
  useReducedMotionEnabled
} from '../../platform/accessibility/use-reduced-motion'
import { Text } from '../../ui/components/Text'
import { formatBadgeCount } from '../../ui/components/Badge'
import { Icon } from '../../ui/icon'
import { cn, MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressFillStyle, pressScaleStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { BOTTOM_DRAWER_EASING } from '../bottom-drawer/bottom-drawer-constants'
import { MobileSearchField } from '../controls/MobileSearchField'
import { useMobileDictationClearance } from '../../dictation/mobile-dictation-host-context'

const FADE_ID = 'bottom-search-bar-fade'
const BUTTON_SIZE = 44
// Paper SearchField's bottom row: 12 between the field and what sits beside it.
const ROW_GAP = 12
const LEADING_SLIDE_MS = 220
// Off the bottom edge on phones with no home indicator.
const MIN_BOTTOM_PADDING = 16
const KEYBOARD_BOTTOM_PADDING = 8

type Surface = 'screen' | 'grouped' | 'sheet'

// The count's 2 pt ring takes the colour the bar fades to.
const RING_CLASS: Record<Surface, string> = {
  screen: 'border-background',
  grouped: 'border-background-grouped',
  sheet: 'border-popover'
}

type IconProps = { size?: number; color?: string; strokeWidth?: number }

type BarButton = {
  icon: ComponentType<IconProps>
  accessibilityLabel: string
  onPress: () => void
  disabled?: boolean
  /** A filter is applied: the button lights up and shows the count. */
  badge?: number
  /** A primary drawn like the filter button instead of filled, e.g. Tasks' New issue. */
  plain?: boolean
}

type BottomSearchBarProps = {
  value: string
  onChangeText: (text: string) => void
  placeholder: string
  /** Bottom safe-area inset of the screen. */
  bottomInset: number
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
  onBlur?: () => void
  /** Close's way out of search, e.g. back to a preset query; defaults to emptying the field. */
  onClear?: () => void
  /** Whether the field holds a search; defaults to non-empty text. False for a seeded default query. */
  hasSearch?: boolean
  editable?: boolean
  accessibilityLabel?: string
  /** Pinned under a sheet's page: the sheet insets its sides and rides the keyboard, and the fade is the sheet's colour. */
  inSheet?: boolean
  /** Over a grouped page (grey under white groups): the fade is the page's grey. */
  grouped?: boolean
}

// Search lives under the thumb on every list screen: a wide field, with a filter button and the primary action beside it.
export function BottomSearchBar({
  value,
  onChangeText,
  placeholder,
  bottomInset,
  leading,
  leadingWithSearch = false,
  primary,
  onCoveredHeightChange,
  onSubmitEditing,
  onBlur,
  onClear,
  hasSearch,
  editable,
  accessibilityLabel,
  inSheet = false,
  grouped = false
}: BottomSearchBarProps) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const keyboardHeight = useKeyboardOcclusion()
  const keyboardUp = keyboardHeight > 0
  const surface: Surface = inSheet ? 'sheet' : grouped ? 'grouped' : 'screen'
  const fadeId = inSheet ? `${FADE_ID}-sheet` : grouped ? `${FADE_ID}-grouped` : FADE_ID
  // Paper's field fill is translucent, so content scrolling under the bar fades out behind it.
  const fadeColor = inSheet
    ? colors.popover
    : grouped
      ? colors.backgroundGrouped
      : colors.background
  const [focused, setFocused] = useState(false)
  const [barHeight, setBarHeight] = useState(0)
  const coveredHeight = barHeight + (inSheet ? 0 : keyboardHeight)
  useEffect(() => {
    onCoveredHeightChange?.(coveredHeight)
  }, [coveredHeight, onCoveredHeightChange])
  useMobileDictationClearance(coveredHeight)
  // Close stays until the keyboard is down: iOS's late click at the tapped spot would otherwise hit the primary action that replaced it.
  const searching = focused || keyboardUp || (hasSearch ?? value.trim() !== '')

  const closeSearch = () => {
    if (onClear) {
      onClear()
    } else {
      onChangeText('')
    }
    setFocused(false)
    Keyboard.dismiss()
  }

  return (
    <View
      // pt-7 is the fade's room above Paper's 8 over the search row.
      className={cn('absolute right-0 bottom-0 left-0 pt-7', inSheet ? 'px-0' : 'px-4')}
      style={
        inSheet
          ? { paddingBottom: 0 }
          : keyboardUp
            ? { bottom: keyboardHeight, paddingBottom: KEYBOARD_BOTTOM_PADDING }
            : { paddingBottom: Math.max(bottomInset, MIN_BOTTOM_PADDING) }
      }
      onLayout={(event) => setBarHeight(event.nativeEvent.layout.height)}
    >
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Svg width="100%" height="100%">
          <Defs>
            <LinearGradient id={fadeId} x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={fadeColor} stopOpacity={0} />
              <Stop offset="0.45" stopColor={fadeColor} stopOpacity={1} />
            </LinearGradient>
          </Defs>
          <Rect width="100%" height="100%" fill={`url(#${fadeId})`} />
        </Svg>
      </View>
      <View className="flex-row items-center gap-3 pt-2">
        {leading ? (
          <LeadingSlot
            button={leading}
            surface={surface}
            hidden={leadingWithSearch ? focused || keyboardUp : searching}
          />
        ) : null}
        <View className="min-w-0 flex-1">
          <MobileSearchField
            value={value}
            onChangeText={onChangeText}
            placeholder={placeholder}
            onFocus={() => setFocused(true)}
            onBlur={() => {
              setFocused(false)
              onBlur?.()
            }}
            onSubmitEditing={onSubmitEditing}
            // Close beside the field is the one way out; a second X inside it read as the same button.
            showClear={false}
            editable={editable}
            accessibilityLabel={accessibilityLabel}
          />
        </View>
        {searching ? (
          <RoundButton
            surface={surface}
            button={{
              icon: X,
              accessibilityLabel: t('components.bottomSearchBar.closeSearch', 'Close search'),
              onPress: closeSearch
            }}
          />
        ) : primary ? (
          <RoundButton surface={surface} button={primary} emphasis={!primary.plain} />
        ) : null}
      </View>
    </View>
  )
}

// Folds the leading button's slot away while searching, so the field grows instead of jumping.
function LeadingSlot({
  button,
  surface,
  hidden
}: {
  button: BarButton
  surface: Surface
  hidden: boolean
}) {
  const reducedMotion = useReducedMotionEnabled()
  const shown = useSharedValue(hidden ? 0 : 1)
  useEffect(() => {
    shown.value = withTiming(hidden ? 0 : 1, {
      duration: reducedMotion === true ? 0 : LEADING_SLIDE_MS,
      easing: BOTTOM_DRAWER_EASING
    })
  }, [hidden, reducedMotion, shown])
  // The page bundle has no worklet plugin, so web mappers read only the dependency list.
  const slotStyle = useAnimatedStyle(
    () => ({ width: shown.value * (BUTTON_SIZE + ROW_GAP), opacity: shown.value }),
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
      <RoundButton button={button} surface={surface} />
    </Animated.View>
  )
}

// Paper IconButton: tonal on content, filled for an emphasised primary, selected while a filter is on.
// Paper's count badge is danger-only, for critical counts, so the filter count is a brand one.
function RoundButton({
  button,
  surface,
  emphasis = false
}: {
  button: BarButton
  surface: Surface
  emphasis?: boolean
}) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const { badge = 0 } = button
  const lit = badge > 0
  const disabled = button.disabled === true
  // Disabled drops to the soft fill, as Paper Button does.
  const filled = emphasis && !lit && !disabled
  const iconColor = disabled
    ? colors.faintForeground
    : lit
      ? colors.brandText
      : filled
        ? colors.primaryForeground
        : colors.foreground
  return (
    <Pressable
      onPress={button.onPress}
      disabled={button.disabled}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={button.accessibilityLabel}
      accessibilityState={{ disabled, selected: lit }}
    >
      {({ pressed }) => (
        <MotionSurface
          className={cn('size-11 items-center justify-center rounded-full', filled && 'bg-primary')}
          style={
            filled
              ? pressScaleStyle(pressed, reduceMotion)
              : lit
                ? pressFillStyle(pressed, colors.brandSubtlePressed, colors.brandSubtle)
                : pressFillStyle(pressed, colors.fillPressed, colors.fill)
          }
        >
          <Icon icon={button.icon} size={24} color={iconColor} />
          {lit ? (
            // Paper's count on an icon: the 20 badge's corner at 22, 4; the ring adds 2 each side.
            <View
              className={cn(
                'absolute top-0.5 left-5 h-6 min-w-6 flex-row items-center justify-center rounded-full border-2 bg-brand px-2',
                RING_CLASS[surface]
              )}
            >
              <Text variant="caption" weight="medium" tone="onBrand" numberOfLines={1}>
                {formatBadgeCount(badge)}
              </Text>
            </View>
          ) : null}
        </MotionSurface>
      )}
    </Pressable>
  )
}

// The slot carries its own gap, so the row's gap is cancelled once it folds to zero.
const styles = StyleSheet.create({
  leadingSlot: { marginRight: -ROW_GAP }
})
