import { ActivityIndicator } from 'react-native'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { Icon, type UiIcon } from '../icon'
import { cn, MotionSurface, Pressable } from '../primitives'
import { pressScaleStyle } from '../press'
import { useUiColors } from '../theme/use-ui-colors'
import type { UiColorName } from '../theme/tokens'
import { Text, type TextTone } from './Text'

// Capsule button (Paper Components › Button): Apple control sizes 32 / 44 / 52, Radix solid / soft /
// ghost variants. One primary per screen; destructive is never primary-styled.
export type ButtonVariant = 'primary' | 'secondary' | 'tertiary' | 'destructive'
export type ButtonSize = 'sm' | 'md' | 'lg'

const SIZE_CLASS: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 gap-2',
  md: 'h-11 px-4 gap-2',
  // Full width inside the 16 margin.
  lg: 'h-13 px-4 gap-2 self-stretch'
}

const FILL_CLASS: Record<ButtonVariant, string | undefined> = {
  primary: 'bg-primary',
  secondary: 'bg-fill',
  tertiary: undefined,
  destructive: 'bg-danger-subtle'
}

const LABEL: Record<ButtonVariant, { tone: TextTone; color: UiColorName }> = {
  primary: { tone: 'onPrimary', color: 'primaryForeground' },
  secondary: { tone: 'foreground', color: 'foreground' },
  tertiary: { tone: 'brand', color: 'brandText' },
  destructive: { tone: 'danger', color: 'dangerText' }
}

// sm draws 32 but keeps a 44 hit area.
const SMALL_HIT_SLOP = { top: 6, bottom: 6, left: 0, right: 0 }

export type ButtonProps = {
  label: string
  onPress?: () => void
  onLongPress?: () => void
  variant?: ButtonVariant
  size?: ButtonSize
  icon?: UiIcon
  disabled?: boolean
  // Spinner before the label; presses are ignored until it clears.
  loading?: boolean
  // The progressive verb shown while loading ("Merging…").
  loadingLabel?: string
  accessibilityLabel?: string
  accessibilityHint?: string
  testID?: string
  className?: string
}

export function Button({
  label,
  onPress,
  onLongPress,
  variant = 'primary',
  size = 'md',
  icon,
  disabled = false,
  loading = false,
  loadingLabel,
  accessibilityLabel,
  accessibilityHint,
  testID,
  className
}: ButtonProps) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  // Disabled is dimmed, not hidden: a filled button falls back to the soft fill with a faint label.
  const label$ = disabled
    ? { tone: 'faint' as const, color: 'faintForeground' as const }
    : LABEL[variant]
  const fill = disabled ? (variant === 'tertiary' ? undefined : 'bg-fill') : FILL_CLASS[variant]
  const shown = loading && loadingLabel !== undefined ? loadingLabel : label
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled, busy: loading }}
      disabled={disabled || loading}
      onPress={onPress}
      onLongPress={onLongPress}
      hitSlop={size === 'sm' ? SMALL_HIT_SLOP : undefined}
      testID={testID}
      className={size === 'lg' ? cn('self-stretch', className) : className}
    >
      {({ pressed }) => (
        <MotionSurface
          className={cn(
            'flex-row items-center justify-center rounded-full',
            SIZE_CLASS[size],
            fill
          )}
          style={pressScaleStyle(pressed, reduceMotion)}
        >
          {loading ? (
            <ActivityIndicator size="small" color={colors[label$.color]} />
          ) : icon ? (
            <Icon icon={icon} size={20} color={colors[label$.color]} />
          ) : null}
          <Text
            variant={size === 'sm' ? 'subhead' : 'body'}
            weight="semibold"
            tone={label$.tone}
            numberOfLines={1}
          >
            {shown}
          </Text>
        </MotionSurface>
      )}
    </Pressable>
  )
}
