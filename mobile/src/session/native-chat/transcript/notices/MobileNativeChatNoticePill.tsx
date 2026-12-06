import type { Play } from 'lucide-react-native'
import { Button } from '../../../../ui/components/Button'
import { Text } from '../../../../ui/components/Text'
import { Icon as UiIconGlyph } from '../../../../ui/icon'
import { cn, MotionSurface, Pressable } from '../../../../ui/primitives'
import { pressScaleStyle } from '../../../../ui/press'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { useReduceMotion } from '../../../../platform/accessibility/use-reduced-motion'

const SMALL_HIT_SLOP = { top: 6, bottom: 6, left: 0, right: 0 }

// The chat's small card action: Paper's small button, secondary, or primary when `primary`.
export function MobileNativeChatNoticePill({
  label,
  Icon,
  TrailingIcon,
  accessibilityHint,
  onPress,
  primary = false,
  disabled = false,
  className
}: {
  label: string
  Icon?: typeof Play
  TrailingIcon?: typeof Play
  accessibilityHint?: string
  onPress: () => void
  primary?: boolean
  disabled?: boolean
  className?: string
}): React.JSX.Element {
  if (!TrailingIcon) {
    return (
      <Button
        size="sm"
        variant={primary ? 'primary' : 'secondary'}
        label={label}
        icon={Icon}
        accessibilityHint={accessibilityHint}
        disabled={disabled}
        onPress={onPress}
        className={className}
      />
    )
  }
  return (
    <TrailingIconPill
      label={label}
      Icon={Icon}
      TrailingIcon={TrailingIcon}
      accessibilityHint={accessibilityHint}
      onPress={onPress}
      primary={primary}
      disabled={disabled}
      className={className}
    />
  )
}

// Button has no trailing glyph, so a disclosure pill draws Paper's small button itself.
function TrailingIconPill({
  label,
  Icon,
  TrailingIcon,
  accessibilityHint,
  onPress,
  primary,
  disabled,
  className
}: {
  label: string
  Icon?: typeof Play
  TrailingIcon: typeof Play
  accessibilityHint?: string
  onPress: () => void
  primary: boolean
  disabled: boolean
  className?: string
}): React.JSX.Element {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const color = disabled
    ? colors.faintForeground
    : primary
      ? colors.primaryForeground
      : colors.foreground
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={SMALL_HIT_SLOP}
      onPress={onPress}
      className={className}
    >
      {({ pressed }) => (
        <MotionSurface
          className={cn(
            'h-8 flex-row items-center justify-center gap-2 rounded-full px-3',
            primary && !disabled ? 'bg-primary' : 'bg-fill'
          )}
          style={pressScaleStyle(pressed, reduceMotion)}
        >
          {Icon ? <UiIconGlyph icon={Icon} size={20} color={color} /> : null}
          <Text
            variant="subhead"
            weight="semibold"
            tone={disabled ? 'faint' : primary ? 'onPrimary' : 'foreground'}
            numberOfLines={1}
          >
            {label}
          </Text>
          <UiIconGlyph icon={TrailingIcon} size={20} color={color} />
        </MotionSurface>
      )}
    </Pressable>
  )
}
