import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { Icon, type UiIcon } from '../icon'
import { cn, MotionSurface, Pressable, View } from '../primitives'
import { pressFillStyle, pressScaleStyle } from '../press'
import { useUiColors } from '../theme/use-ui-colors'

// 44 hit area, 24 icon (Paper Components › IconButton). Plain for bar items, tonal on content,
// filled for the one primary (Send). Always has an accessibility label.
export type IconButtonVariant = 'plain' | 'tonal' | 'filled'

export type IconButtonProps = {
  icon: UiIcon
  accessibilityLabel: string
  onPress?: () => void
  onLongPress?: () => void
  variant?: IconButtonVariant
  // A toggle (Pin) that is on: brand-subtle fill, brand-text icon.
  selected?: boolean
  disabled?: boolean
  // A danger dot over the icon's top-right corner.
  badge?: boolean
  // The surface under the button, so the dot's 2 pt cut-out matches it.
  badgeRingClassName?: string
  testID?: string
  className?: string
}

export function IconButton({
  icon,
  accessibilityLabel,
  onPress,
  onLongPress,
  variant = 'plain',
  selected = false,
  disabled = false,
  badge = false,
  badgeRingClassName = 'border-background',
  testID,
  className
}: IconButtonProps) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  // A disabled filled button falls back to the soft fill with a faint icon, as Paper's disabled Button does.
  const iconColor = disabled
    ? colors.faintForeground
    : selected
      ? colors.brandText
      : variant === 'filled'
        ? colors.primaryForeground
        : colors.foreground
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled, selected: selected || undefined }}
      disabled={disabled}
      onPress={onPress}
      onLongPress={onLongPress}
      testID={testID}
      className={className}
    >
      {({ pressed }) => (
        <MotionSurface
          className={cn(
            'size-11 items-center justify-center rounded-full',
            variant === 'filled' && !selected && (disabled ? 'bg-fill' : 'bg-primary')
          )}
          style={
            variant === 'filled' && !selected
              ? pressScaleStyle(pressed, reduceMotion)
              : selected
                ? pressFillStyle(pressed, colors.brandSubtlePressed, colors.brandSubtle)
                : variant === 'tonal'
                  ? pressFillStyle(pressed, colors.fillPressed, colors.fill)
                  : pressFillStyle(pressed, colors.fillPressed)
          }
        >
          <Icon icon={icon} size={24} color={iconColor} />
          {badge ? (
            <View
              className={cn(
                'absolute top-1.5 right-1.5 size-2.5 rounded-full border-2 bg-danger',
                badgeRingClassName
              )}
            />
          ) : null}
        </MotionSurface>
      )}
    </Pressable>
  )
}
