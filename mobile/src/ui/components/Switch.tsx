import { ActivityIndicator, Platform, Switch as NativeSwitch } from 'react-native'
import { View } from '../primitives'
import { useUiColors } from '../theme/use-ui-colors'

// Paper Components › Switch: the native control with platform motion and haptic. Only ever inside a
// ListRow, which is the whole hit target, and it takes effect at once (no Save).
export type SwitchProps = {
  value: boolean
  onValueChange: (value: boolean) => void
  accessibilityLabel: string
  disabled?: boolean
  // The change is applying: a spinner leads and the switch locks.
  pending?: boolean
  testID?: string
}

export function Switch({
  value,
  onValueChange,
  accessibilityLabel,
  disabled = false,
  pending = false,
  testID
}: SwitchProps) {
  const colors = useUiColors()
  // RN-Web paints the on knob from its own activeThumbColor (teal by default).
  const webThumb = Platform.OS === 'web' ? { activeThumbColor: colors.brandForeground } : {}
  return (
    <View className="flex-row items-center gap-2">
      {pending ? <ActivityIndicator size="small" color={colors.mutedForeground} /> : null}
      <NativeSwitch
        value={value}
        onValueChange={onValueChange}
        disabled={disabled || pending}
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled: disabled || pending, busy: pending, checked: value }}
        trackColor={{ true: colors.brand, false: colors.fillPressed }}
        ios_backgroundColor={colors.fillPressed}
        // iOS draws its own white knob and shadow; Android and the page need one.
        thumbColor={Platform.OS === 'ios' ? undefined : colors.brandForeground}
        // Disabled and pending are 50% on every platform.
        style={disabled || pending ? { opacity: 0.5 } : undefined}
        testID={testID}
        {...webThumb}
      />
    </View>
  )
}
