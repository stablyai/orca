import { Platform } from 'react-native'
import { triggerSelection } from '../../platform/haptics/haptics'
import { Switch } from '../../ui/components/Switch'
import { duration, ease } from '../../ui/motion'
import { cn, MotionSurface, Pressable } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { cssTransition } from '../motion/css-transition'

export type MobileSwitchProps = {
  value: boolean
  onValueChange: (value: boolean) => void
  accessibilityLabel: string
  disabled?: boolean
  testID?: string
}

// Track 51 − 2 × 2 inset − 27 knob.
const KNOB_TRAVEL = 20
// Reaches a 44 pt target without making the row taller than its siblings.
const HIT_SLOP = { top: 7, bottom: 7 } as const

/** The shared switch as Paper draws it: iOS's own UISwitch there, the same 51 × 31 switch elsewhere. */
export function MobileSwitch({
  value,
  onValueChange,
  accessibilityLabel,
  disabled = false,
  testID
}: MobileSwitchProps) {
  const colors = useUiColors()
  if (Platform.OS === 'ios') {
    return (
      <Switch
        value={value}
        onValueChange={onValueChange}
        accessibilityLabel={accessibilityLabel}
        disabled={disabled}
        testID={testID}
      />
    )
  }
  return (
    <Pressable
      onPress={() => {
        triggerSelection()
        onValueChange(!value)
      }}
      disabled={disabled}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled }}
      aria-checked={value}
      testID={testID}
      hitSlop={HIT_SLOP}
      className={cn('h-[31px] w-[51px] shrink-0 rounded-full p-0.5', disabled && 'opacity-50')}
      style={{ backgroundColor: value ? colors.brand : colors.fillPressed }}
    >
      <MotionSurface
        className="size-[27px] rounded-full bg-background shadow-[0_3px_8px_#00000026,0_1px_1px_#0000000F]"
        style={{
          transform: [{ translateX: value ? KNOB_TRAVEL : 0 }],
          ...cssTransition(['transform'], duration.base, ease.out)
        }}
      />
    </Pressable>
  )
}
