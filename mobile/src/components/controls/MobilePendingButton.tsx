import type { ReactNode } from 'react'
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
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
  onLongPress,
  style,
  labelStyle,
  numberOfLines = 1,
  icon,
  iconOnly = false,
  labelContent,
  spinnerColor,
  disabledStyle,
  pressLook,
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
  /** Drawn in place of the label's text, e.g. one that fades as its words change. */
  labelContent?: ReactNode
  spinnerColor: string
  /** A control whose unavailable state is part of its design (an empty composer's Send). */
  disabledStyle?: StyleProp<ViewStyle>
  /** How it answers a finger, in place of dimming. */
  pressLook?: (pressed: boolean) => StyleProp<ViewStyle>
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
      style={({ pressed }) => [
        style,
        pressLook ? pressLook(pressed) : pressed && styles.pressed,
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
          {/* Keep the button sized and its Android views mounted as pending toggles opacity (RN #60018). */}
          {icon ? (
            <View collapsable={Platform.OS !== 'android'} style={pending && styles.hidden}>
              {icon}
            </View>
          ) : null}
          {iconOnly ? null : labelContent ? (
            <View
              collapsable={Platform.OS !== 'android'}
              style={[styles.labelContent, pending && styles.hidden]}
            >
              {labelContent}
            </View>
          ) : (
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
  // Shrinks to the button's padding, so a long label wraps instead of spilling out.
  labelContent: { flexShrink: 1 },
  hidden: { opacity: 0 },
  spinner: StyleSheet.absoluteFill
})
