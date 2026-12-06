import type { ReactNode } from 'react'
import {
  Animated,
  Pressable,
  StyleSheet,
  Text,
  View,
  type Insets,
  type StyleProp,
  type TextStyle,
  type ViewStyle
} from 'react-native'
import Svg, { Circle, Path } from 'react-native-svg'
import { triggerMediumImpact } from '../../platform/haptics/haptics'
import { Spinner } from '../../ui/components/Progress'
import { PRESS_OPACITY, SPINNER_TURN_MS } from '../../ui/motion'
import { useWorkingRingRotation } from '../motion/use-working-motion'

/**
 * A button whose press sends something to the host and waits. The pending rule, shared by every
 * such control: the control that started the send shows `pending` (same size and colour, its
 * content swapped for a spinner, presses ignored) until the send settles — a list row keeps its
 * content and shows the spinner after it, as list rows show progress; the send ticks
 * `triggerSelection` as it starts (`useMobilePendingControl` does both), and a failure buzzes
 * through the chat's send-error reporter. Other controls the send locks pass `disabled` and take
 * the one disabled look. A long press opens a menu, so it buzzes medium here; callers don't.
 */
export function MobilePendingButton({
  label,
  pending = false,
  disabled = false,
  onPress,
  onLongPress,
  style,
  labelStyle,
  numberOfLines = 1,
  icon,
  iconOnly = false,
  spinnerColor,
  disabledStyle,
  hitSlop,
  accessibilityLabel,
  accessibilityHint,
  testID,
  contentStyle,
  children
}: {
  /** Shown unless `iconOnly`; always the accessible name unless `accessibilityLabel` is given. */
  label: string
  pending?: boolean
  disabled?: boolean
  onPress: () => void
  onLongPress?: () => void
  style: StyleProp<ViewStyle>
  labelStyle?: StyleProp<TextStyle>
  /** 0 lets a long label wrap inside the button. */
  numberOfLines?: number
  icon?: ReactNode
  iconOnly?: boolean
  spinnerColor: string
  /** A control whose unavailable state is part of its design (an empty composer's Send). */
  disabledStyle?: StyleProp<ViewStyle>
  hitSlop?: number | Insets
  accessibilityLabel?: string
  accessibilityHint?: string
  testID?: string
  /** A list row's content (a choice's label and description) in place of the icon and label; it stays readable while the row's send is out. */
  children?: ReactNode
  contentStyle?: StyleProp<ViewStyle>
}): React.JSX.Element {
  const off = disabled || pending
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: off, busy: pending }}
      // react-native-web maps aria-busy but not accessibilityState.busy.
      aria-busy={pending}
      disabled={off}
      onPress={onPress}
      onLongPress={
        onLongPress
          ? () => {
              triggerMediumImpact()
              onLongPress()
            }
          : undefined
      }
      hitSlop={hitSlop}
      testID={testID}
      // Runtime press and lock looks on the caller's own button style: Paper's 0.85 press, the
      // Switch's 50% dim (a caller-styled fill can't swap to Paper's disabled fill).
      style={({ pressed }) => [
        style,
        pressed && { opacity: PRESS_OPACITY },
        disabled && !pending && (disabledStyle ?? { opacity: 0.5 })
      ]}
    >
      {children ? (
        <>
          <View style={contentStyle}>{children}</View>
          {/* A list row shows progress as Paper's Spinner after its content. */}
          {pending ? <Spinner /> : null}
        </>
      ) : (
        <>
          {/* The content keeps the button's size while it spins. */}
          {icon ? <View style={pending ? HIDDEN : undefined}>{icon}</View> : null}
          {iconOnly ? null : (
            <Text style={[labelStyle, pending && HIDDEN]} numberOfLines={numberOfLines}>
              {label}
            </Text>
          )}
          {pending ? (
            <View pointerEvents="none" style={CENTERED}>
              <ButtonSpinner color={spinnerColor} />
            </View>
          ) : null}
        </>
      )}
    </Pressable>
  )
}

const HIDDEN = { opacity: 0 } as const
const CENTERED = {
  ...StyleSheet.absoluteFill,
  alignItems: 'center',
  justifyContent: 'center'
} as const

// Paper Button's loading spinner: a 25% ring with a quarter arc, a turn every 500 ms; it keeps
// turning under Reduce Motion because it carries status.
function ButtonSpinner({ color }: { color: string }) {
  const ring = useWorkingRingRotation(true, SPINNER_TURN_MS)
  return (
    <Animated.View ref={ring.ref} style={[SPINNER_BOX, ring.style]}>
      <Svg width={20} height={20} viewBox="0 0 20 20">
        <Circle
          cx={10}
          cy={10}
          r={7.5}
          fill="none"
          stroke={color}
          strokeOpacity={0.25}
          strokeWidth={2}
        />
        <Path
          d="M10 2.5A7.5 7.5 0 0 1 17.5 10"
          fill="none"
          stroke={color}
          strokeWidth={2}
          strokeLinecap="round"
        />
      </Svg>
    </Animated.View>
  )
}

const SPINNER_BOX = { width: 20, height: 20 } as const
