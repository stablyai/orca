import { useCallback, useEffect, useRef, useState, type ComponentProps } from 'react'
import { AccessibilityInfo, Animated, Pressable, Text, View } from 'react-native'
import { transientToastStylesSheet } from './transient-toast-styles'
import { spacing } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'

/** One thing to do about the message, such as Restart, beside it in the toast. */
export type TransientToastAction = { label: string; onPress: () => void }

/** A toast's words and its one action, if any: the shape every toast takes, e.g. the shared update line. */
export type ToastContent = { message: string; action?: TransientToastAction | null }

/** A toast given as words alone or with its action. */
export function toastContent(toast: string | ToastContent): ToastContent {
  return typeof toast === 'string' ? { message: toast } : toast
}

/** A message that shows for three seconds (five with an action), for surfaces that cover the session's own toast. */
export function useTransientToast() {
  const [message, setMessage] = useState<string | null>(null)
  const [action, setAction] = useState<TransientToastAction | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const show = useCallback((text: string, next?: TransientToastAction) => {
    clearTimeout(timer.current)
    setMessage(text)
    setAction(next ?? null)
    // The toast has no focus or live region, so announce it on both platforms.
    AccessibilityInfo.announceForAccessibility(next ? `${text}. ${next.label}` : text)
    timer.current = setTimeout(
      () => {
        setMessage(null)
        setAction(null)
      },
      next ? 5_000 : 3_000
    )
  }, [])
  const showToast = useCallback(
    (toast: string | ToastContent) => {
      const { message: text, action: next } = toastContent(toast)
      show(text, next ?? undefined)
    },
    [show]
  )
  return { message, action, showToast, showActionToast: show }
}

export function TransientToast({
  message,
  bottomInset,
  action
}: {
  message: string | null
  bottomInset: number
  action?: TransientToastAction | null
}) {
  const transientToastStyles = useThemedStyles(transientToastStylesSheet)
  // The live region stays mounted so a screen reader hears the message appear; the page has no announceForAccessibility.
  return (
    <View
      accessibilityLiveRegion="polite"
      pointerEvents={message && action ? 'box-none' : 'none'}
      style={[transientToastStyles.toast, { bottom: bottomInset + spacing.lg }]}
    >
      {message && action ? (
        <View style={[transientToastStyles.toastText, transientToastStyles.withAction]}>
          <Text style={transientToastStyles.message}>{message}</Text>
          <Pressable
            onPress={action.onPress}
            hitSlop={12}
            accessibilityRole="button"
            style={({ pressed }) => [
              transientToastStyles.actionPress,
              pressed && transientToastStyles.actionPressed
            ]}
          >
            <Text style={transientToastStyles.action}>{action.label}</Text>
          </Pressable>
        </View>
      ) : message ? (
        <Text style={transientToastStyles.toastText}>{message}</Text>
      ) : null}
    </View>
  )
}

function AnimatedToast({
  toast: { message, action },
  animatedStyle
}: {
  toast: ToastContent
  animatedStyle: ComponentProps<typeof Animated.View>['style']
}) {
  const styles = useThemedStyles(transientToastStylesSheet)
  return (
    <Animated.View
      pointerEvents={action ? 'box-none' : 'none'}
      style={[styles.toast, animatedStyle]}
    >
      {action ? (
        <View style={[styles.toastText, styles.withAction]}>
          <Text style={styles.message}>{message}</Text>
          <Pressable
            onPress={action.onPress}
            hitSlop={12}
            accessibilityRole="button"
            style={({ pressed }) => [styles.actionPress, pressed && styles.actionPressed]}
          >
            <Text style={styles.action}>{action.label}</Text>
          </Pressable>
        </View>
      ) : (
        <Text style={styles.toastText}>{message}</Text>
      )}
    </Animated.View>
  )
}

export function renderAnimatedToast(
  toast: string | ToastContent | null,
  animatedStyle: ComponentProps<typeof Animated.View>['style']
) {
  return toast ? <AnimatedToast toast={toastContent(toast)} animatedStyle={animatedStyle} /> : null
}
