import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { AccessibilityInfo, Pressable, Text, View } from 'react-native'
import { transientToastStylesSheet } from './transient-toast-styles'
import { toastContent, type ToastContent, type TransientToastAction } from './toast-content'
import { useMotionState } from '../motion/page-motion'
import { MotionView } from '../motion/css-transition'
import { EASE_OUT } from '../motion/sheet-motion-values'
import { MOTION_ROLES } from '../motion/motion-roles'
import { spacing } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'

const { toastIn, toastOut } = MOTION_ROLES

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

type ShownToast = { message: string; action: TransientToastAction | null }

/**
 * The app's one toast: it rises 8 pt from the bottom as it fades in (250 ms) and fades out in
 * 150 ms, on the compositor on pages. `lift` raises it at once, e.g. above the keyboard.
 */
export function TransientToast({
  bottomInset,
  lift = 0,
  ...props
}: {
  /** Words alone, or the shared toast shape with its action. */
  message: string | ToastContent | null
  bottomInset: number
  action?: TransientToastAction | null
  lift?: number
}) {
  const content = props.message === null ? null : toastContent(props.message)
  const message = content?.message ?? null
  const action = props.action ?? content?.action ?? null
  const transientToastStyles = useThemedStyles(transientToastStylesSheet)
  // The last message stays drawn while it fades out; a new one replaces it at once.
  const [shown, setShown] = useState<ShownToast | null>(null)
  const [phase, setPhase] = useState<'hidden' | 'in' | 'out'>('hidden')
  // Tapping the action is done with the toast: it fades out though its caller still holds it.
  const [dismissed, setDismissed] = useState<ShownToast | null>(null)
  const current =
    message && !(dismissed?.message === message && dismissed.action === action) ? message : null
  if (current && (shown?.message !== current || shown.action !== action)) {
    setShown({ message: current, action })
  }
  // After a commit, so a toast that's there as the screen mounts still rises in.
  useLayoutEffect(() => {
    setPhase((phaseNow) => (current ? 'in' : phaseNow === 'in' ? 'out' : phaseNow))
  }, [current])
  useEffect(() => {
    if (phase !== 'out') {
      return undefined
    }
    const timer = setTimeout(() => setPhase('hidden'), toastOut.opacityMs)
    return () => clearTimeout(timer)
  }, [phase])
  const motion = useMotionState(
    phase === 'in'
      ? { opacity: 1, translateY: 0 }
      : { opacity: 0, translateY: phase === 'out' ? 0 : toastIn.fromTranslateY },
    { duration: phase === 'in' ? toastIn.ms : toastOut.opacityMs, curve: EASE_OUT }
  )
  const drawn = phase === 'hidden' ? null : shown
  // Only a shown toast with an action takes taps; text alone never covers what's under it.
  const pointerEvents = phase === 'in' && drawn?.action ? 'box-none' : 'none'
  // The live region stays mounted so a screen reader hears the message appear; the page has no announceForAccessibility.
  return (
    <View
      accessibilityLiveRegion="polite"
      pointerEvents={pointerEvents}
      style={[
        transientToastStyles.toast,
        { bottom: bottomInset + spacing.lg, transform: [{ translateY: -lift }] }
      ]}
    >
      <MotionView ref={motion.ref} style={motion.style} pointerEvents={pointerEvents}>
        {drawn?.action ? (
          <View style={[transientToastStyles.toastText, transientToastStyles.withAction]}>
            <Text style={transientToastStyles.message}>{drawn.message}</Text>
            <Pressable
              onPress={() => {
                setDismissed(drawn)
                drawn.action?.onPress()
              }}
              accessibilityRole="button"
              style={({ pressed }) => [
                transientToastStyles.actionPress,
                pressed && transientToastStyles.actionPressed
              ]}
            >
              <Text style={transientToastStyles.action}>{drawn.action.label}</Text>
            </Pressable>
          </View>
        ) : drawn ? (
          <Text style={transientToastStyles.toastText}>{drawn.message}</Text>
        ) : null}
      </MotionView>
    </View>
  )
}
