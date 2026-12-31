import type { ReactNode } from 'react'
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  View,
  type Insets,
  type StyleProp,
  type TextStyle,
  type ViewProps,
  type ViewStyle
} from 'react-native'
import { triggerMediumImpact } from '../../platform/haptics/haptics'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { useStartTick } from '../../platform/haptics/start-tick'
import { feedback } from '../../theme/mobile-theme'
import { GlassPressable } from './GlassPressable'
import { pressFeedbackStyle } from './press-feedback'
import { ControlSwap, SwapFace } from '../motion/ControlSwap'

/**
 * A button whose press sends something to the host and waits. The pending rule, shared by every
 * such control: the control that started the send shows `pending` (same size and colour, its
 * content swapped for a spinner, presses ignored) until the send settles — a list row keeps its
 * content and shows the spinner after it, as list rows show progress; it ticks as the send its
 * press started begins, and a failure buzzes through `failToast` or the chat's send-error reporter. Other controls the send locks pass `disabled` and take
 * the one disabled look. A long press opens a menu, so it buzzes medium here; callers don't.
 */
export function MobilePendingButton({
  label,
  pending = false,
  disabled = false,
  onPress,
  onLongPress,
  onPointerDown,
  onPointerUp,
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
  /** From `useTapAfterFlick`. */
  onPointerDown?: ViewProps['onPointerDown']
  onPointerUp?: ViewProps['onPointerUp']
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
  /** How it answers a finger, in place of the glass swell. */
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
  const reduceMotion = useReduceMotion()
  const notePress = useStartTick(pending)
  return (
    <GlassPressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={accessibilityHint}
      accessibilityState={{ disabled: off, busy: pending }}
      // react-native-web maps aria-busy but not accessibilityState.busy.
      aria-busy={pending}
      disabled={off}
      onPress={() => {
        notePress()
        onPress()
      }}
      onLongPress={
        onLongPress
          ? () => {
              triggerMediumImpact()
              onLongPress()
            }
          : undefined
      }
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      hitSlop={hitSlop}
      testID={testID}
      style={(pressed) => [
        style,
        pressLook
          ? pressLook(pressed)
          : !children
            ? pressFeedbackStyle('glass', pressed, { fill: '', reduceMotion, wide: true })
            : pressed && styles.pressed,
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
          {/* Hidden, not gone: the button keeps its size, and Android its views (RN #60018). */}
          {icon ? <SwapFace shown={!pending}>{icon}</SwapFace> : null}
          {iconOnly ? null : (
            <SwapFace shown={!pending} style={styles.label}>
              {labelContent ?? (
                <Text style={labelStyle} numberOfLines={numberOfLines}>
                  {label}
                </Text>
              )}
            </SwapFace>
          )}
          <View pointerEvents="none" style={styles.spinner}>
            <ControlSwap swapKey={pending ? 'pending' : 'idle'} icon>
              {pending ? <ActivityIndicator size="small" color={spinnerColor} /> : null}
            </ControlSwap>
          </View>
        </>
      )}
    </GlassPressable>
  )
}

const styles = StyleSheet.create({
  pressed: { opacity: feedback.pressedOpacity },
  disabled: { opacity: feedback.disabledOpacity },
  // Shrinks to the button's padding, so a long label wraps instead of spilling out.
  label: { flexShrink: 1 },
  spinner: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' }
})
