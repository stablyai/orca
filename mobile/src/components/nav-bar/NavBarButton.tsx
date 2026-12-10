import { createContext, useContext, type ComponentType, type Ref } from 'react'
import {
  Pressable,
  Text,
  View,
  type HostInstance,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { feedback, radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

export const NAV_BAR_BUTTON_SIZE = 36
/** The pad around the circle that makes a 44 pt target; pages ignore hitSlop. Negative margins keep the 36 pt layout. */
const TARGET_PAD = spacing.xs

/** Set by a bar on light grey (a sheet's header, a grouped page): bgRaised is that grey, so its buttons take a fill that reads on it. */
export const NavBarButtonOnSheetContext = createContext(false)

type IconProps = { size?: number; color?: string; strokeWidth?: number }

type NavBarButtonProps = {
  ref?: Ref<HostInstance>
  icon: ComponentType<IconProps>
  accessibilityLabel: string
  onPress: () => void
  /** Drawn size. The header stays at 36; a Duo rail control passes the 44pt target. */
  size?: number
  /** The screen or panel this button opens is showing. */
  active?: boolean
  disabled?: boolean
  /** Work it started is still running, e.g. a refresh; screen readers say so. */
  busy?: boolean
  /** The icon's colour while not active, e.g. a PR state's. */
  iconColor?: string
  /** A count on the button's corner, e.g. items that need you; nothing at 0. */
  badge?: { count: number; color: string }
}

// A round top-bar button; the bar floats over content like the composer, so its buttons are round too.
// `ref` is the circle, so menus anchor to what the eye sees, not the larger target.
export function NavBarButton({
  ref,
  icon: Icon,
  accessibilityLabel,
  onPress,
  size = NAV_BAR_BUTTON_SIZE,
  active = false,
  disabled = false,
  busy = false,
  iconColor,
  badge
}: NavBarButtonProps) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const onSheet = useContext(NavBarButtonOnSheetContext)
  return (
    <Pressable
      // Keep opacity on Pressable (collapsable={false}) so pressing never reparents children during Android Fabric screen pops.
      style={({ pressed }) => [
        styles.target,
        size >= 44 && styles.targetExact,
        pressed && styles.pressed,
        disabled && styles.disabled
      ]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled, selected: active, busy }}
    >
      <View
        ref={ref}
        collapsable={false}
        style={[
          styles.button,
          size !== NAV_BAR_BUTTON_SIZE && { width: size, height: size },
          onSheet && styles.onSheet,
          active && styles.active
        ]}
      >
        <Icon
          size={size / 2}
          color={active ? colors.bgBase : (iconColor ?? colors.textPrimary)}
          strokeWidth={2.1}
        />
        {badge ? <NavBarBadge count={badge.count} color={badge.color} /> : null}
      </View>
    </Pressable>
  )
}

/** A count on a control's corner, ringed in the surface colour so it reads over the edge; nothing at 0. */
export function NavBarBadge({
  count,
  color,
  ringColor,
  style
}: {
  count: number
  color: string
  ringColor?: string
  style?: StyleProp<ViewStyle>
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  if (count <= 0) {
    return null
  }
  return (
    <View
      style={[
        styles.badge,
        { backgroundColor: color, borderColor: ringColor ?? colors.bgBase },
        style
      ]}
    >
      <Text
        numberOfLines={1}
        style={[
          styles.badgeText,
          { color: color === colors.agentQuestion ? colors.onAgentQuestion : colors.onAccent }
        ]}
      >
        {count > 99 ? '99+' : count}
      </Text>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  target: { padding: TARGET_PAD, margin: -TARGET_PAD },
  // A 44pt Duo rail control is already the hit target; the header pad would grow it.
  targetExact: { padding: 0, margin: 0 },
  button: {
    width: NAV_BAR_BUTTON_SIZE,
    height: NAV_BAR_BUTTON_SIZE,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bgRaised
  },
  onSheet: { backgroundColor: colors.cardPillFill },
  active: {
    backgroundColor: colors.surfaceBright
  },
  pressed: {
    opacity: feedback.pressedOpacity
  },
  disabled: {
    opacity: feedback.disabledOpacity
  },
  // 18 with its 2 pt ring leaves the 13 pt line of type.badge room.
  badge: {
    position: 'absolute',
    top: -spacing.xs,
    right: -spacing.xs,
    minWidth: 18,
    height: 18,
    paddingHorizontal: spacing.xs,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2
  },
  badgeText: type.badge
}))
