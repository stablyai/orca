import { useRef, type ReactNode } from 'react'
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type Insets,
  type StyleProp,
  type TextStyle,
  type ViewStyle
} from 'react-native'
import { triggerMediumImpact } from '../../platform/haptics/haptics'
import { feedback } from '../../theme/mobile-theme'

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
  onPressStart,
  onPressEnd,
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
  /** Bind the action before a pointer release or keyup can see a changed target. */
  onPressStart?: () => void
  /** Discard a captured touch even when the gesture ends without a press. */
  onPressEnd?: () => void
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
  // The screen may already have other touches when this button acquires its first one.
  const buttonTouches = useRef<Set<GestureResponderEvent['nativeEvent']['identifier']> | null>(null)
  const endPress = () => {
    buttonTouches.current = null
    onPressEnd?.()
  }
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
      // Pressability repeats onPressIn on re-entry and may delay onPressOut past the next touch.
      onTouchStart={
        Platform.OS !== 'web' && onPressStart
          ? (event) => {
              const touches = (buttonTouches.current ??= new Set())
              if (touches.size === 0) {
                onPressStart()
              }
              touches.add(event.nativeEvent.identifier)
            }
          : undefined
      }
      onTouchEnd={
        Platform.OS !== 'web' && (onPressStart || onPressEnd)
          ? (event) => {
              const touches = buttonTouches.current
              if (touches?.delete(event.nativeEvent.identifier) && touches.size === 0) {
                endPress()
              }
            }
          : undefined
      }
      onTouchCancel={onPressStart || onPressEnd ? endPress : undefined}
      onPointerDown={Platform.OS === 'web' ? onPressStart : undefined}
      onPointerCancel={Platform.OS === 'web' ? onPressEnd : undefined}
      onPressIn={
        onPressStart &&
        ((event) => {
          if (event.type === 'keydown') {
            onPressStart()
          }
        })
      }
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
      style={({ pressed }) => [
        style,
        pressed && styles.pressed,
        disabled && !pending && (disabledStyle ?? styles.disabled)
      ]}
    >
      {children ? (
        <>
          <View style={contentStyle}>{children}</View>
          {pending ? <ActivityIndicator size="small" color={spinnerColor} /> : null}
        </>
      ) : (
        <>
          {/* The content keeps the button's size while it spins. */}
          {icon ? <View style={pending && styles.hidden}>{icon}</View> : null}
          {iconOnly ? null : (
            <Text style={[labelStyle, pending && styles.hidden]} numberOfLines={numberOfLines}>
              {label}
            </Text>
          )}
          {pending ? (
            <ActivityIndicator size="small" color={spinnerColor} style={styles.spinner} />
          ) : null}
        </>
      )}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  pressed: { opacity: feedback.pressedOpacity },
  disabled: { opacity: feedback.disabledOpacity },
  hidden: { opacity: 0 },
  spinner: StyleSheet.absoluteFill
})
