import { ActivityIndicator, Platform, Switch as NativeSwitch } from 'react-native'
import { cssTransition } from '../../components/motion/css-transition'
import { duration, ease } from '../motion'
import { cn, MotionSurface, Pressable, View } from '../primitives'
import { useUiColors } from '../theme/use-ui-colors'

// Paper Components › Switch: 51 × 31 track, 27 knob, 2 inset; on brand, off fill-pressed; disabled
// and pending at 50%. iOS uses UISwitch, which Paper copies; elsewhere the drawn switch is built
// as Paper draws it. Only ever inside a ListRow, and it takes effect at once (no Save).
export type SwitchProps = {
  value: boolean
  onValueChange: (value: boolean) => void
  accessibilityLabel: string
  disabled?: boolean
  // The change is applying: a spinner leads and the switch locks.
  pending?: boolean
  testID?: string
}

// Track 51 − 2 × 2 inset − 27 knob.
const KNOB_TRAVEL = 20

export function Switch({
  value,
  onValueChange,
  accessibilityLabel,
  disabled = false,
  pending = false,
  testID
}: SwitchProps) {
  const colors = useUiColors()
  const locked = disabled || pending
  return (
    <View className="flex-row items-center gap-2">
      {pending ? <ActivityIndicator size="small" color={colors.mutedForeground} /> : null}
      {Platform.OS === 'ios' ? (
        <NativeSwitch
          value={value}
          onValueChange={onValueChange}
          disabled={locked}
          accessibilityLabel={accessibilityLabel}
          trackColor={{ true: colors.brand, false: colors.fillPressed }}
          ios_backgroundColor={colors.fillPressed}
          thumbColor={colors.background}
          style={locked ? { opacity: 0.5 } : undefined}
          testID={testID}
        />
      ) : (
        <Pressable
          accessibilityRole="switch"
          accessibilityLabel={accessibilityLabel}
          accessibilityState={{ checked: value, disabled: locked, busy: pending }}
          disabled={locked}
          onPress={() => onValueChange(!value)}
          testID={testID}
          className={cn('h-[31px] w-[51px] rounded-full p-0.5', locked && 'opacity-50')}
          style={{
            backgroundColor: value ? colors.brand : colors.fillPressed
          }}
        >
          <MotionSurface
            className="size-[27px] rounded-full bg-background shadow-[0_3px_8px_#00000026,0_1px_1px_#0000000F]"
            style={{
              transform: [{ translateX: value ? KNOB_TRAVEL : 0 }],
              ...cssTransition(['transform'], duration.base, ease.out)
            }}
          />
        </Pressable>
      )}
    </View>
  )
}
