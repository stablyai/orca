import { createContext, useContext, type ComponentType, type Ref } from 'react'
import type { HostInstance, StyleProp, ViewStyle } from 'react-native'
import { Text } from '../../ui/components/Text'
import { formatBadgeCount } from '../../ui/components/Badge'
import { Icon } from '../../ui/icon'
import { cn, MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressFillStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

// Paper IconButton's 44 box.
export const NAV_BAR_BUTTON_SIZE = 44

/** Set by a bar on light grey (a sheet's header, a grouped page), so a badge's ring matches that grey. */
export const NavBarButtonOnSheetContext = createContext(false)

type IconProps = { size?: number; color?: string; strokeWidth?: number }

type NavBarButtonProps = {
  ref?: Ref<HostInstance>
  icon: ComponentType<IconProps>
  accessibilityLabel: string
  onPress: () => void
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

// A plain Paper IconButton for bars: no fill at rest, fill-pressed on touch, brand-subtle while active.
// `ref` is the visible box, so menus anchor to what the eye sees.
export function NavBarButton({
  ref,
  icon,
  accessibilityLabel,
  onPress,
  size = NAV_BAR_BUTTON_SIZE,
  active = false,
  disabled = false,
  busy = false,
  iconColor,
  badge
}: NavBarButtonProps) {
  const colors = useUiColors()
  const onSheet = useContext(NavBarButtonOnSheetContext)
  const color = disabled
    ? colors.faintForeground
    : active
      ? colors.brandText
      : (iconColor ?? colors.foreground)
  const fill = active
    ? (pressed: boolean) => pressFillStyle(pressed, colors.brandSubtlePressed, colors.brandSubtle)
    : (pressed: boolean) => pressFillStyle(pressed, colors.fillPressed)
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled, selected: active, busy }}
    >
      {({ pressed }) => (
        <MotionSurface
          ref={ref}
          className={cn(
            'items-center justify-center rounded-full',
            size === NAV_BAR_BUTTON_SIZE && 'size-11'
          )}
          style={
            size === NAV_BAR_BUTTON_SIZE
              ? fill(pressed)
              : { ...fill(pressed), width: size, height: size }
          }
        >
          <Icon icon={icon} size={24} color={color} />
          {badge && badge.count > 0 ? (
            // Paper's count on an icon: the 20 badge's corner at 22, 4; the ring adds 2 each side.
            <View pointerEvents="none" className="absolute top-0.5 left-5">
              <NavBarBadge
                count={badge.count}
                color={badge.color}
                ringColor={onSheet ? colors.backgroundGrouped : colors.background}
              />
            </View>
          ) : null}
        </MotionSurface>
      )}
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
  const colors = useUiColors()
  const legacy = useMobileColors()
  if (count <= 0) {
    return null
  }
  // "Needs you" is Paper's warning: amber with its dark text.
  const warning = color === legacy.agentQuestion || color === colors.warning
  return (
    <View
      className={cn(
        'h-6 min-w-6 flex-row items-center justify-center rounded-full border-2 px-2',
        warning && 'bg-warning'
      )}
      style={[
        warning ? undefined : { backgroundColor: color },
        { borderColor: ringColor ?? colors.background },
        style
      ]}
    >
      <Text
        variant="caption"
        weight="medium"
        tone="inherit"
        numberOfLines={1}
        className={warning ? 'text-warning-foreground' : 'text-brand-foreground'}
      >
        {formatBadgeCount(count)}
      </Text>
    </View>
  )
}
