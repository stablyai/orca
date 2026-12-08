import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AccessibilityInfo, Animated, PanResponder, Platform } from 'react-native'
import { SuccessGlyph } from '../glyphs'
import {
  toastContent,
  type ToastContent,
  type TransientToastAction
} from '../../components/feedback/toast-content'
import { MotionView } from '../../components/motion/css-transition'
import { MOTION_ROLES } from '../../components/motion/motion-roles'
import { useMotionState } from '../../components/motion/page-motion'
import { Icon } from '../icon'
import { Pressable, View } from '../primitives'
import { duration, ease, PRESS_OPACITY, spring } from '../motion'
import { useUiColors } from '../theme/use-ui-colors'
import { Text } from './Text'

// Paper Components › Toast (M3 snackbar + Geist toast): 48 tall, popover, radius 16, elevation 1.
// One at a time, 8 above the tab bar. Message only: 4 s. With Undo: 10 s or until acted on.

export type ToastTone = 'neutral' | 'success'

// Words alone, or words with their one action; `tone: 'success'` adds the check mark.
export type ToastRequest = string | (ToastContent & { tone?: ToastTone })

type ShownToast = { message: string; action: TransientToastAction | null; tone: ToastTone }

const MESSAGE_MS = 4_000
const ACTION_MS = 10_000
// Past this far down, or this fast, a release dismisses.
const SWIPE_DISMISS_PX = 24
const SWIPE_DISMISS_VELOCITY = 0.3

function request(toast: ToastRequest): ShownToast {
  if (typeof toast === 'string') {
    return { message: toast, action: null, tone: 'neutral' }
  }
  const { message, action } = toastContent(toast)
  return { message, action: action ?? null, tone: toast.tone ?? 'neutral' }
}

// useTransientToast's queue with Paper's timing: a plain toast waits behind an Undo toast, so Undo
// stays reachable for its full 10 s.
export function useToast() {
  const [toast, setToast] = useState<ShownToast | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const holdingAction = useRef(false)
  const queued = useRef<ShownToast | null>(null)
  const generation = useRef(0)
  useEffect(() => () => clearTimeout(timer.current), [])

  const present = useCallback((next: ShownToast) => {
    clearTimeout(timer.current)
    generation.current += 1
    const gen = generation.current
    const finish = () => {
      holdingAction.current = false
      const waiting = queued.current
      queued.current = null
      if (waiting) {
        present(waiting)
      } else {
        setToast(null)
      }
    }
    holdingAction.current = next.action !== null
    if (!next.action) {
      queued.current = null
    }
    const action = next.action
    setToast(
      action
        ? {
            ...next,
            action: {
              label: action.label,
              onPress: () => {
                holdingAction.current = false
                clearTimeout(timer.current)
                const before = generation.current
                action.onPress()
                if (generation.current === before) {
                  finish()
                } else {
                  // The action showed a fresher toast; drop anything stale queued behind it.
                  queued.current = null
                }
              }
            }
          }
        : next
    )
    // The toast takes no focus, so announce it on both platforms.
    AccessibilityInfo.announceForAccessibility(
      action ? `${next.message}. ${action.label}` : next.message
    )
    timer.current = setTimeout(
      () => {
        if (generation.current === gen) {
          finish()
        }
      },
      action ? ACTION_MS : MESSAGE_MS
    )
  }, [])

  const showToast = useCallback(
    (toastRequest: ToastRequest) => {
      const next = request(toastRequest)
      if (!next.action && holdingAction.current) {
        queued.current = next
        return
      }
      present(next)
    },
    [present]
  )
  const dismiss = useCallback(() => {
    clearTimeout(timer.current)
    generation.current += 1
    holdingAction.current = false
    const waiting = queued.current
    queued.current = null
    if (waiting) {
      present(waiting)
    } else {
      setToast(null)
    }
  }, [present])

  return { toast, showToast, dismiss }
}

// The drawn toast, without position or motion.
export function ToastSurface({
  message,
  action,
  tone = 'neutral',
  onAction
}: {
  message: string
  action?: TransientToastAction | null
  tone?: ToastTone
  onAction?: () => void
}) {
  const colors = useUiColors()
  return (
    <View className="h-12 flex-row items-center gap-3 rounded-lg bg-popover px-4 shadow-menu">
      {tone === 'success' ? <Icon icon={SuccessGlyph} size={20} color={colors.success} /> : null}
      <Text variant="subhead" numberOfLines={1} className="min-w-0 flex-1">
        {message}
      </Text>
      {action ? (
        // A 44 tall target that doesn't grow the toast: the page ignores hitSlop.
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action.label}
          onPress={onAction ?? action.onPress}
          className="-mx-2 -my-3 shrink-0 px-2 py-3"
        >
          {({ pressed }) => (
            <Text
              variant="subhead"
              weight="semibold"
              tone="brand"
              numberOfLines={1}
              style={{ opacity: pressed ? PRESS_OPACITY : 1 }}
            >
              {action.label}
            </Text>
          )}
        </Pressable>
      ) : null}
    </View>
  )
}

// spring.default as Reanimated's duration/dampingRatio form (k = (2π/d)², ζ = c / 2√(km)).
const SPRING_DEFAULT = {
  duration: Math.round(
    ((2 * Math.PI) / Math.sqrt(spring.default.stiffness / spring.default.mass)) * 1000
  ),
  dampingRatio:
    spring.default.damping / (2 * Math.sqrt(spring.default.stiffness * spring.default.mass))
}

export type ToastProps = {
  // useToast().toast; null hides it.
  toast: ToastRequest | null
  // The tab bar's height (or the bottom safe area where there is none): the toast sits 8 above it.
  bottomInset: number
  // Swiped away; pass useToast().dismiss.
  onDismiss?: () => void
  // Raises it at once, e.g. above the keyboard.
  lift?: number
}

export function Toast({ toast, bottomInset, onDismiss, lift = 0 }: ToastProps) {
  return (
    <ToastView
      next={toast === null ? null : request(toast)}
      bottomInset={bottomInset}
      onDismiss={onDismiss}
      lift={lift}
    />
  )
}

function ToastView({
  next,
  bottomInset,
  onDismiss,
  lift
}: {
  next: ShownToast | null
  bottomInset: number
  onDismiss: (() => void) | undefined
  lift: number
}) {
  // The last toast stays drawn while it fades out; a new one replaces it at once.
  const [shown, setShown] = useState<ShownToast | null>(null)
  const [phase, setPhase] = useState<'hidden' | 'in' | 'out'>('hidden')
  // Tapping the action or swiping is done with the toast, though its caller may still hold it.
  const [dismissed, setDismissed] = useState<ShownToast | null>(null)
  const isDismissed =
    dismissed !== null &&
    next !== null &&
    dismissed.message === next.message &&
    dismissed.action === next.action
  if (dismissed !== null && !isDismissed) {
    setDismissed(null)
  }
  const current = next && !isDismissed ? next : null
  if (
    current &&
    (shown?.message !== current.message ||
      shown.action !== current.action ||
      shown.tone !== current.tone)
  ) {
    setShown(current)
  }
  const showing = current !== null
  useLayoutEffect(() => {
    setPhase((now) => (showing ? 'in' : now === 'in' ? 'out' : now))
  }, [showing])
  const drag = useRef(new Animated.Value(0)).current
  useEffect(() => {
    if (phase === 'in') {
      drag.setValue(0)
    }
    if (phase !== 'out') {
      return undefined
    }
    const timer = setTimeout(() => {
      setPhase('hidden')
      drag.setValue(0)
    }, duration.fast)
    return () => clearTimeout(timer)
  }, [phase, drag])

  // Fade on timing (in 200, out 150); the rise on spring.default. Springs never move opacity.
  const fade = useMotionState(
    { opacity: phase === 'in' ? 1 : 0 },
    { duration: phase === 'in' ? duration.base : duration.fast, curve: ease.out }
  )
  const rise = useMotionState(
    { translateY: phase === 'hidden' ? MOTION_ROLES.toastIn.fromTranslateY : 0 },
    { spring: SPRING_DEFAULT }
  )

  const latest = useRef({ shown, onDismiss })
  useEffect(() => {
    latest.current = { shown, onDismiss }
  })
  const swipe = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) =>
          gesture.dy > 4 && Math.abs(gesture.dy) > Math.abs(gesture.dx),
        onPanResponderMove: (_event, gesture) => drag.setValue(Math.max(0, gesture.dy)),
        onPanResponderRelease: (_event, gesture) => {
          if (gesture.dy > SWIPE_DISMISS_PX || gesture.vy > SWIPE_DISMISS_VELOCITY) {
            setDismissed(latest.current.shown)
            latest.current.onDismiss?.()
            return
          }
          Animated.spring(drag, {
            toValue: 0,
            ...spring.release,
            velocity: gesture.vy,
            useNativeDriver: Platform.OS !== 'web'
          }).start()
        },
        onPanResponderTerminate: () => drag.setValue(0)
      }),
    [drag]
  )

  const drawn = phase === 'hidden' ? null : shown
  const pointerEvents = phase === 'in' ? 'box-none' : 'none'
  return (
    // The live region stays mounted so a screen reader hears the message appear on the page.
    <View
      accessibilityLiveRegion="polite"
      pointerEvents={pointerEvents}
      className="absolute right-0 left-0 px-4"
      style={{ bottom: bottomInset + 8, transform: [{ translateY: -lift }] }}
    >
      <MotionView ref={fade.ref} style={fade.style} pointerEvents={pointerEvents}>
        <MotionView ref={rise.ref} style={rise.style} pointerEvents={pointerEvents}>
          <Animated.View
            style={{ transform: [{ translateY: drag }] }}
            pointerEvents={pointerEvents}
            {...swipe.panHandlers}
          >
            {drawn ? (
              <ToastSurface
                message={drawn.message}
                action={drawn.action}
                tone={drawn.tone}
                onAction={() => {
                  setDismissed(drawn)
                  drawn.action?.onPress()
                }}
              />
            ) : null}
          </Animated.View>
        </MotionView>
      </MotionView>
    </View>
  )
}
