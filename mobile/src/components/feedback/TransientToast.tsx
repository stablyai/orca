import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { transientToastStylesSheet } from './transient-toast-styles'
import { EvenLinesText } from './EvenLinesText'
import { toastContent, type ToastContent, type TransientToastAction } from './toast-content'
import { useToastAnnouncer } from './use-toast-announcer'
import { useMotionState } from '../motion/page-motion'
import { MotionView } from '../motion/css-transition'
import { useKeyboardFollow } from '../motion/keyboard-follow'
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
  // A plain toast (such as an unrelated error) queues behind an active action toast so Undo stays reachable.
  const activeAction = useRef<ToastContent | null>(null)
  const queuedMessage = useRef<ToastContent | null>(null)
  // One with an action that a failure took the place of; it comes back after.
  const suspended = useRef<ToastContent | null>(null)
  const announce = useToastAnnouncer()
  const generation = useRef(0)
  const onScreen = useRef(true)
  useEffect(() => {
    onScreen.current = true
    return () => {
      onScreen.current = false
      clearTimeout(timer.current)
    }
  }, [])
  const present = useCallback(
    (toast: ToastContent, after: ToastContent | null = null) => {
      const { message: text, action: next } = toast
      clearTimeout(timer.current)
      suspended.current = after
      generation.current += 1
      const gen = generation.current
      const finishAction = () => {
        activeAction.current = null
        const queued = queuedMessage.current
        queuedMessage.current = null
        if (queued !== null) {
          present(queued)
        } else {
          setMessage(null)
          setAction(null)
        }
      }
      if (next) {
        activeAction.current = toast
        const wrapped: TransientToastAction = {
          label: next.label,
          onPress: () => {
            activeAction.current = null
            clearTimeout(timer.current)
            const before = generation.current
            next.onPress()
            if (generation.current === before) {
              finishAction()
            } else {
              // The action surfaced a fresher toast; drop any stale message queued behind it.
              queuedMessage.current = null
            }
          }
        }
        setMessage(text)
        setAction(wrapped)
        announce(toast)
        timer.current = setTimeout(() => {
          if (generation.current === gen) {
            finishAction()
          }
        }, 5_000)
        return
      }
      activeAction.current = null
      queuedMessage.current = null
      setMessage(text)
      setAction(null)
      announce(toast)
      timer.current = setTimeout(() => {
        if (generation.current === gen) {
          if (after) {
            present(after)
          } else {
            setMessage(null)
            setAction(null)
          }
        }
      }, 3_000)
    },
    [announce]
  )
  /** Takes the toast away early, e.g. as another page covers what it was about; one waiting behind it shows. */
  const dismissToast = useCallback(() => {
    if (queuedMessage.current !== null) {
      present(queuedMessage.current)
      return
    }
    clearTimeout(timer.current)
    generation.current += 1
    activeAction.current = null
    suspended.current = null
    setMessage(null)
    setAction(null)
  }, [present])
  /** False when nobody sees it, since its screen has gone. */
  const showToast = useCallback(
    (toast: string | ToastContent): boolean => {
      const content = toastContent(toast)
      if (content.failure) {
        present(content, activeAction.current ?? suspended.current)
      } else if (!content.action && activeAction.current) {
        queuedMessage.current = content
      } else {
        present(content, content.action ? null : suspended.current)
      }
      return onScreen.current
    },
    [present]
  )
  const showActionToast = useCallback(
    (text: string, next?: TransientToastAction) => showToast({ message: text, action: next }),
    [showToast]
  )
  return { message, action, showToast, showActionToast, dismissToast }
}

type ShownToast = { message: string; action: TransientToastAction | null }

/**
 * The app's one toast: it rises 8 pt from the bottom as it fades in (250 ms) and fades out in
 * 150 ms, on the compositor on pages. It rides the keyboard by `lift`; what else is in it moves at once.
 */
export function TransientToast({
  bottomInset,
  lift = 0,
  keyboard = lift,
  evenLines = false,
  ...props
}: {
  /** Words alone, or the shared toast shape with its action. */
  message: string | ToastContent | null
  bottomInset: number
  action?: TransientToastAction | null
  lift?: number
  /** The keyboard's own part of `lift`. */
  keyboard?: number
  /** Breaks words alone near the middle when they take two lines; not in a page. */
  evenLines?: boolean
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
  const isDismissed =
    dismissed !== null &&
    message !== null &&
    dismissed.message === message &&
    dismissed.action === action
  if (dismissed !== null && !isDismissed) {
    setDismissed(null)
  }
  const current = message && !isDismissed ? message : null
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
  const follow = useKeyboardFollow(lift, keyboard)
  const drawn = phase === 'hidden' ? null : shown
  // Only a shown toast with an action takes taps; text alone never covers what's under it.
  const pointerEvents = phase === 'in' && drawn?.action ? 'box-none' : 'none'
  // The live region stays mounted so a screen reader hears the message appear; VoiceOver ignores it in a page.
  return (
    <MotionView
      accessibilityLiveRegion="polite"
      pointerEvents={pointerEvents}
      style={[transientToastStyles.toast, { bottom: bottomInset + spacing.lg }, follow]}
    >
      {/* The pill fades itself: glass under a fading wrapper loses its blur until the end. */}
      <MotionView
        ref={motion.ref}
        style={[drawn && transientToastStyles.pill, motion.style]}
        pointerEvents={pointerEvents}
      >
        {drawn?.action ? (
          <View style={transientToastStyles.withAction}>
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
        ) : drawn && evenLines ? (
          <EvenLinesText key={drawn.message} style={transientToastStyles.toastText}>
            {drawn.message}
          </EvenLinesText>
        ) : drawn ? (
          <Text style={transientToastStyles.toastText}>{drawn.message}</Text>
        ) : null}
      </MotionView>
    </MotionView>
  )
}
