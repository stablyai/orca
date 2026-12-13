import { createContext, type ComponentType, type Ref } from 'react'
import {
  Pressable,
  Text,
  View,
  type HostInstance,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { ChevronLeft } from 'lucide-react-native'
import { feedback, radii, spacing, type } from '../../theme/mobile-theme'
import { useSessionListLongPressProps } from '../../navigation/session-list-long-press-props'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

export const NAV_BAR_BUTTON_SIZE = 36
/** The icon grid: a 22 pt box with a 2 pt line, as the tab count's square. */
export const NAV_BAR_ICON_SIZE = 22
const ICON_STROKE = 2
/** Lucide's chevron fills half its box, so this size draws it 9 x 16 pt. */
const BACK_ICON_SIZE = 28
const LUCIDE_BOX = 24
/** The pad around the button that makes a 44 pt target; pages ignore hitSlop. Negative margins keep the 36 pt layout. */
const TARGET_PAD = spacing.xs

/** Set by a bar on light grey (a sheet's header, a grouped page). Nothing reads it since the buttons lost their fill; removed separately. */
export const NavBarButtonOnSheetContext = createContext(false)

type IconProps = { size?: number; color?: string; strokeWidth?: number }

type NavBarButtonProps = {
  ref?: Ref<HostInstance>
  icon: ComponentType<IconProps>
  accessibilityLabel: string
  onPress: () => void
  size?: number
  /** Replaces the session-list long press. Tap still uses onPress. */
  onLongPress?: () => void
  /** The screen or panel this button opens is showing. */
  active?: boolean
  disabled?: boolean
  /** Work it started is still running, e.g. a refresh; screen readers say so. */
  busy?: boolean
  /** The icon's colour, e.g. a PR state's. */
  iconColor?: string
}

// A top-bar button: a bare icon, filled only while what it opens is showing.
// `ref` is the 36 pt button, so menus anchor to what the eye sees, not the larger target.
export function NavBarButton({
  ref,
  icon: Icon,
  accessibilityLabel,
  onPress,
  size = NAV_BAR_BUTTON_SIZE,
  onLongPress,
  active = false,
  disabled = false,
  busy = false,
  iconColor
}: NavBarButtonProps) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const sessionListLongPress = useSessionListLongPressProps(onLongPress)
  const longPress = Icon === ChevronLeft || onLongPress != null ? sessionListLongPress : undefined
  const iconSize = Icon === ChevronLeft ? BACK_ICON_SIZE : NAV_BAR_ICON_SIZE
  return (
    <Pressable
      // Keep opacity on Pressable (collapsable={false}) so pressing never reparents children during Android Fabric screen pops.
      style={({ pressed }) => [
        styles.target,
        pressed && styles.pressed,
        disabled && styles.disabled
      ]}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled, selected: active, busy }}
      {...longPress}
    >
      <View
        ref={ref}
        collapsable={false}
        style={[
          styles.button,
          size !== NAV_BAR_BUTTON_SIZE && { width: size, height: size },
          active && styles.active
        ]}
      >
        <Icon
          size={iconSize}
          color={iconColor ?? colors.textPrimary}
          strokeWidth={(ICON_STROKE * LUCIDE_BOX) / iconSize}
        />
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
  button: {
    width: NAV_BAR_BUTTON_SIZE,
    height: NAV_BAR_BUTTON_SIZE,
    borderRadius: radii.control,
    alignItems: 'center',
    justifyContent: 'center'
  },
  active: {
    backgroundColor: colors.cardPillFill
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
