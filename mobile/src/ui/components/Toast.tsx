import { brandDisplayText } from '../../../../src/shared/quibo/display-text'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Platform, useWindowDimensions, View } from 'react-native'
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler'
import Animated, {
  Easing,
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming
} from 'react-native-reanimated'
import { projectedRelease, RUBBER_BAND } from '../../components/motion/gesture-release-motion'
import { useAccessibilityAnnouncer } from '../../platform/accessibility/accessibility-announcer'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { Icon } from '../icons/Icon'
import { CheckmarkCircle02Icon } from '../icons/icon-set'
import { duration, ease, reducedCrossfade, spring, springFor } from '../motion/motion-tokens'
import { radius, screenMargin, space } from '../theme/tokens'
import { uiStyleSheet, useUiStyles } from '../theme/ui-theme'
import { Button } from './Button'
import { Text } from './Text'

export type ToastOptions = {
  // Noun + verb, e.g. "Workspace archived".
  message: string
  // The success mark; errors go in a Banner, never a toast.
  tone?: 'success'
  // One text action at most, and it also exists elsewhere on the screen.
  action?: { label: string; onPress: () => void }
}

// M3's short duration; with an action it stays at least 10 s (Polaris, M3).
const MESSAGE_MS = 4000
const ACTION_MS = 10000
// From just below the slot's bottom edge: the toast's 48 plus the slot's 8.
// The drag's rubber band and release projection are the app's gesture numbers (not in Paper).
const OFFSCREEN = space[12] + space[2]
const DISMISS_DISTANCE = space[12] / 2

const sheet = uiStyleSheet(({ colors, elevation }) => ({
  slot: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingBottom: space[2],
    pointerEvents: 'box-none'
  },
  toast: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space[3],
    minHeight: space[12],
    paddingHorizontal: space[4],
    borderRadius: radius.lg,
    backgroundColor: colors.popover,
    ...elevation.menu
  },
  message: { flex: 1, minWidth: 0 },
  liveRegion: { position: 'absolute', width: 1, height: 1, overflow: 'hidden' },
  // Cancels the sm Button's 12 side padding, so the label sits where Paper draws it.
  action: { flexShrink: 0, marginHorizontal: -space[3] }
}))

// The drawing only; show one with showToast and a ToastHost.
export function Toast({ message, tone, action }: ToastOptions): React.JSX.Element {
  const styles = useUiStyles(sheet)
  return (
    <View style={styles.toast}>
      {tone === 'success' ? <Icon icon={CheckmarkCircle02Icon} size={20} tone="success" /> : null}
      <Text variant="subhead" numberOfLines={1} style={styles.message}>
        {message}
      </Text>
      {action ? (
        <View style={styles.action}>
          <Button variant="tertiary" size="sm" label={action.label} onPress={action.onPress} />
        </View>
      ) : null}
    </View>
  )
}

type ShownToast = ToastOptions & { id: number }

let current: ShownToast | null = null
let lastId = 0
const listeners = new Set<() => void>()

function publish(next: ShownToast | null): void {
  current = next
  listeners.forEach((listener) => listener())
}

// With no host left, the toast goes too, so a later host never shows a stale Undo.
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      current = null
    }
  }
}

const readCurrent = () => current

function dismissToast(id: number): void {
  if (current?.id === id) {
    publish(null)
  }
}

/**
 * One at a time: a new toast sends the one on screen away first. Dropped when no host is mounted.
 * No haptic: the Motion board keeps success/error haptics for significant outcomes, the caller's call.
 */
export function showToast(options: ToastOptions): void {
  if (listeners.size === 0) {
    return
  }
  lastId += 1
  publish({ ...options, message: brandDisplayText(options.message), id: lastId })
}

/**
 * Where toasts appear: mount one in the content area that ends at the tab bar's hairline. It
 * spans that area's bottom edge, 16 from the sides and 8 above the edge.
 */
export function ToastHost(): React.JSX.Element {
  const styles = useUiStyles(sheet)
  const { width } = useWindowDimensions()
  const announce = useAccessibilityAnnouncer()
  const latest = useSyncExternalStore(subscribe, readCurrent, readCurrent)
  const [shown, setShown] = useState<ShownToast | null>(null)
  // The page's fallback when the shell can't speak; native always speaks.
  const [unspoken, setUnspoken] = useState<ShownToast | null>(null)

  // The next toast comes on once the last one has gone.
  useEffect(() => {
    if (shown === null && latest !== null) {
      setShown(latest)
    }
  }, [latest, shown])

  useEffect(() => {
    if (shown === null) {
      return undefined
    }
    let live = true
    void announce(shown.message).then((spoken) => {
      if (live && !spoken) {
        setUnspoken(shown)
      }
    })
    return () => {
      live = false
    }
  }, [announce, shown])

  return (
    // Its own root so the swipe works wherever it is mounted; a nested root does nothing.
    <GestureHandlerRootView style={[styles.slot, { paddingHorizontal: screenMargin(width) }]}>
      {Platform.OS === 'web' ? (
        <View aria-live="polite" style={styles.liveRegion}>
          {unspoken && unspoken.id === shown?.id ? (
            <Text key={unspoken.id}>{unspoken.message}</Text>
          ) : null}
        </View>
      ) : null}
      {shown ? (
        <ToastPresence
          key={shown.id}
          toast={shown}
          leaving={latest?.id !== shown.id}
          onGone={setShown}
        />
      ) : null}
    </GestureHandlerRootView>
  )
}

function ToastPresence({
  toast,
  leaving,
  onGone
}: {
  toast: ShownToast
  leaving: boolean
  // The host's setter, so it stays the same across renders.
  onGone: (next: null) => void
}): React.JSX.Element {
  const reduceMotion = useReduceMotion()
  const [held, setHeld] = useState(false)
  const [startReduced] = useState(reduceMotion)
  const offset = useSharedValue(startReduced ? 0 : OFFSCREEN)
  const opacity = useSharedValue(0)
  // Read by the pan, so a drag that ends after a replace can't undo the exit.
  const gone = useSharedValue(false)

  // Motion board: translate from its edge + fade; enter spring.default + base, exit fast.
  // Reduce Motion keeps only the fades.
  useEffect(() => {
    if (leaving) {
      gone.value = true
      const exit = {
        duration: duration.fast,
        easing: Easing.bezier(...ease.out),
        reduceMotion: ReduceMotion.Never
      }
      opacity.value = withTiming(0, exit, (finished) => {
        'worklet'
        if (finished) {
          runOnJS(onGone)(null)
        }
      })
      if (!reduceMotion) {
        offset.value = withTiming(Math.max(OFFSCREEN, offset.value), exit)
      }
      return
    }
    opacity.value = withTiming(1, {
      duration: reduceMotion ? reducedCrossfade.duration : duration.base,
      easing: Easing.bezier(...ease.out),
      reduceMotion: ReduceMotion.Never
    })
    if (!reduceMotion) {
      offset.value = withSpring(0, { ...spring.default, reduceMotion: ReduceMotion.Never })
    }
  }, [gone, leaving, offset, onGone, opacity, reduceMotion])

  // The clock stops while a finger is on the toast (not in Paper).
  useEffect(() => {
    if (leaving || held) {
      return undefined
    }
    const timer = setTimeout(() => dismissToast(toast.id), toast.action ? ACTION_MS : MESSAGE_MS)
    return () => clearTimeout(timer)
  }, [held, leaving, toast])

  // Worklets capture whole objects, so they get the id alone, never the caller's action.
  const id = toast.id
  // Where the drag picked the toast up, so it tracks 1:1 from mid-enter or mid-settle.
  const dragFrom = useSharedValue(0)
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!leaving)
        .activeOffsetY([-10, 10])
        .onBegin(() => {
          runOnJS(setHeld)(true)
        })
        .onStart((event) => {
          dragFrom.value = offset.value - event.translationY
        })
        .onUpdate((event) => {
          if (gone.value) {
            return
          }
          const y = dragFrom.value + event.translationY
          offset.value = y < 0 ? y * RUBBER_BAND.sheet : y
        })
        .onEnd((event) => {
          if (gone.value) {
            return
          }
          const velocity = event.velocityY
          if (projectedRelease(offset.value, velocity) > DISMISS_DISTANCE) {
            runOnJS(dismissToast)(id)
            return
          }
          // Motion board: swipe settles on spring.release, which Reduce Motion turns into default.
          offset.value = withSpring(0, {
            ...springFor('release', reduceMotion),
            velocity,
            reduceMotion: ReduceMotion.Never
          })
        })
        .onFinalize(() => {
          runOnJS(setHeld)(false)
        }),
    [dragFrom, gone, id, leaving, offset, reduceMotion]
  )

  // Web has no worklet plugin; mapper hooks need this explicit dependency list.
  const motion = useAnimatedStyle(
    () => ({ opacity: opacity.value, transform: [{ translateY: offset.value }] }),
    [offset, opacity]
  )

  // A double tap during the exit must not undo twice.
  const fired = useRef(false)
  const action = toast.action
  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={motion}>
        <Toast
          message={toast.message}
          tone={toast.tone}
          action={
            action
              ? {
                  label: action.label,
                  onPress: () => {
                    if (fired.current) {
                      return
                    }
                    fired.current = true
                    dismissToast(id)
                    action.onPress()
                  }
                }
              : undefined
          }
        />
      </Animated.View>
    </GestureDetector>
  )
}
