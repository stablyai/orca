import { X, type LucideIcon } from 'lucide-react-native'
import { useReduceMotion } from '../../../../platform/accessibility/use-reduced-motion'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { MotionSurface, Pressable } from '../../../../ui/primitives'
import { pressScaleStyle } from '../../../../ui/press'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'

// Paper's compact control: 32 tall, grown to a 44 target.
const CHIP_HIT_SLOP = { top: 6, bottom: 6, left: 0, right: 0 }

/** Touch has no hover, so the exit affordance always shows. */
export function MobileNativeChatComposerModeChip({
  icon,
  label,
  exitLabel,
  testID,
  disabled = false,
  onExit
}: {
  icon: LucideIcon
  label: string
  exitLabel: string
  testID: string
  disabled?: boolean
  onExit: () => void
}): React.JSX.Element {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={exitLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={CHIP_HIT_SLOP}
      onPress={onExit}
      testID={testID}
      className="shrink-0"
    >
      {({ pressed }) => (
        <MotionSurface
          className="h-8 flex-row items-center gap-1 rounded-full bg-fill pr-2 pl-3"
          style={pressScaleStyle(pressed, reduceMotion)}
        >
          <Icon
            icon={icon}
            size={16}
            color={disabled ? colors.faintForeground : colors.foreground}
          />
          <Text variant="subhead" weight="medium" tone={disabled ? 'faint' : 'foreground'}>
            {label}
          </Text>
          <Icon icon={X} size={16} color={colors.mutedForeground} />
        </MotionSurface>
      )}
    </Pressable>
  )
}
