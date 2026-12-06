import type { ComponentType } from 'react'
import { ChevronDown } from 'lucide-react-native'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { Text, type TextTone } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { cn, MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressScaleStyle } from '../../ui/press'
import type { UiColorName } from '../../ui/theme/tokens'
import { useUiColors } from '../../ui/theme/use-ui-colors'

type IconProps = { size?: number; color?: string; strokeWidth?: number }

type FilterChipProps = {
  label: string
  onPress: () => void
  /** A filter is applied, or the chip is the picked option. */
  active?: boolean
  icon?: ComponentType<IconProps>
  /** Draws a chevron: the chip opens a menu or sheet. */
  menu?: boolean
  disabled?: boolean
  accessibilityLabel?: string
  /** 'answer': a row's answer at its own width; 'quiet': its quieter one, text alone. */
  variant?: 'filter' | 'answer' | 'quiet'
}

type Look = 'rest' | 'quiet' | 'active' | 'disabled'

// Quiet is text alone: no capsule in any state.
const LOOK: Record<Look, { fill?: string; tone: TextTone; color: UiColorName }> = {
  rest: { fill: 'bg-fill', tone: 'foreground', color: 'foreground' },
  quiet: { tone: 'muted', color: 'mutedForeground' },
  active: { fill: 'bg-brand-subtle', tone: 'brand', color: 'brandText' },
  disabled: { fill: 'bg-fill', tone: 'faint', color: 'faintForeground' }
}

// Paper Button sm secondary (32 capsule, 15/20 semibold, 44 touch box); active is the brand-subtle
// selected chip. Chips share a row's spare width when they fit; once the row scrolls they keep their size.
export function FilterChip({
  label,
  onPress,
  active = false,
  icon,
  menu = false,
  disabled = false,
  accessibilityLabel,
  variant = 'filter'
}: FilterChipProps) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const quiet = variant === 'quiet'
  const look: Look = disabled ? 'disabled' : active ? 'active' : quiet ? 'quiet' : 'rest'
  const color = colors[LOOK[look].color]
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled, selected: active }}
      className={cn('min-h-11 justify-center', variant === 'filter' ? 'grow' : 'grow-0')}
    >
      {({ pressed }) => (
        <MotionSurface
          className={cn(
            'h-8 flex-row items-center justify-center gap-2 rounded-full',
            quiet ? 'px-0' : cn('px-3', LOOK[look].fill)
          )}
          style={pressScaleStyle(pressed, reduceMotion)}
        >
          {icon ? <Icon icon={icon} size={20} color={color} /> : null}
          <Text variant="subhead" weight="semibold" tone={LOOK[look].tone} numberOfLines={1}>
            {label}
          </Text>
          {menu ? (
            <View className="-ml-1">
              <Icon icon={ChevronDown} size={16} color={color} />
            </View>
          ) : null}
        </MotionSurface>
      )}
    </Pressable>
  )
}
