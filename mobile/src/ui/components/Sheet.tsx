import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Keyboard,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions
} from 'react-native'
import { GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler'
import Animated, {
  ReduceMotion,
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming
} from 'react-native-reanimated'
import { resolveBottomDrawerKeyboardInset } from '../../components/bottom-drawer/bottom-drawer-keyboard-inset'
import { useWindowSafeAreaInsets } from '../../layout/side-safe-area'
import { useBackClaim } from '../../navigation/use-back-claim'
import { useMobileScreenReaderOn } from '../../platform/accessibility/use-mobile-screen-reader-on'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { hostOs } from '../../platform/host-os'
import {
  currentSoftKeyboardHeight,
  subscribeSoftKeyboard
} from '../../platform/keyboard/keyboard-occlusion'
import { haptics } from '../motion/haptics'
import { duration, spring, springFor } from '../motion/motion-tokens'
import { radius, space } from '../theme/tokens'
import { uiStyleSheet, useUiStyles } from '../theme/ui-theme'
import { SheetBar, type SheetBarVariant } from './SheetBar'
import { detentOffset, fadeTiming, sheetStops, type SheetDetent } from './sheet-motion'
import { useSheetDrag } from './use-sheet-drag'

export type { SheetDetent } from './sheet-motion'

// Paper's Sheet board: 32 × 4 handle 8 below the top of a 20 row, in a 48 target.
const GRABBER_ROW = 20
const GRABBER_WIDTH = 32
const GRABBER_HEIGHT = 4
const GRABBER_TARGET = space[12]

type SheetCommonProps = {
  open: boolean
  /** The sheet closed itself (swipe, scrim, Back, Cancel or ✕); set `open` to false. */
  onClose: () => void
  /** The sheet has left and its Modal is gone: the moment to open the next overlay. */
  onExited?: () => void
  title: string
  /** Where it opens; every sheet resizes between medium and large. */
  detent?: SheetDetent
  /** Pass while there are unsaved changes: every way out calls this instead of closing, so the caller can ask first. */
  onDismissAttempt?: () => void
  children: ReactNode
}

export type SheetProps = SheetCommonProps & SheetBarVariant

/** A modal sheet over a scrim: grabber, medium and large detents, drag to resize or dismiss. */
export function Sheet(props: SheetProps): React.JSX.Element | null {
  const { open, onClose, onExited, onDismissAttempt, children } = props
  const styles = useUiStyles(sheet)
  const reduceMotion = useReduceMotion()
  // react-native-web always reports a screen reader. One opens at large, where everything scrolls.
  const screenReaderOn = useMobileScreenReaderOn() && Platform.OS !== 'web'
  const openDetent = screenReaderOn ? 'large' : (props.detent ?? 'medium')
  const insets = useWindowSafeAreaInsets()
  const { height: windowHeight } = useWindowDimensions()
  const stops = useMemo(() => sheetStops(windowHeight, insets.top), [windowHeight, insets.top])
  const canClose = onDismissAttempt === undefined

  const [mounted, setMounted] = useState(open)
  if (open && !mounted) {
    setMounted(true)
  }
  const [detent, setDetent] = useState<SheetDetent>(openDetent)
  const [keyboardInset, setKeyboardInset] = useState(0)
  // Shown: on screen or on its way. Closing: already leaving, so `open` turning false starts nothing.
  const shown = useRef(false)
  const closing = useRef(false)

  const offset = useSharedValue(stops.full)
  const scrim = useSharedValue(0)
  const fade = useSharedValue(1)
  const exiting = useSharedValue(false)

  const finishClose = useCallback(() => {
    shown.current = false
    closing.current = false
    setMounted(false)
    setKeyboardInset(0)
  }, [])

  const animateClose = useCallback(
    (velocity: number, released: boolean) => {
      'worklet'
      exiting.set(true)
      const done = (finished?: boolean) => {
        'worklet'
        if (finished) {
          runOnJS(finishClose)()
        }
      }
      scrim.set(withTiming(0, fadeTiming(reduceMotion ? duration.fast : duration.base)))
      if (reduceMotion) {
        fade.set(withTiming(0, fadeTiming(duration.fast), done))
        return
      }
      const config = released ? spring.release : spring.default
      offset.set(
        withSpring(
          stops.full,
          { ...config, velocity, overshootClamping: true, reduceMotion: ReduceMotion.Never },
          done
        )
      )
    },
    [exiting, fade, finishClose, offset, reduceMotion, scrim, stops.full]
  )

  const settle = useCallback(
    (to: number, velocity: number) => {
      'worklet'
      // Medium is no hard edge, so only there may a release overshoot.
      offset.set(
        withSpring(to, {
          ...springFor('release', reduceMotion),
          velocity,
          overshootClamping: to !== stops.medium,
          reduceMotion: ReduceMotion.Never
        })
      )
      scrim.set(withTiming(1, fadeTiming(duration.base)))
    },
    [offset, reduceMotion, scrim, stops.medium]
  )

  const moveTo = useCallback(
    (to: SheetDetent) => {
      setDetent(to)
      if (to === 'medium') {
        Keyboard.dismiss()
      }
      const target = detentOffset(to, stops)
      if (reduceMotion) {
        offset.set(target)
        return
      }
      offset.set(
        withSpring(target, {
          ...spring.default,
          overshootClamping: to === 'large',
          reduceMotion: ReduceMotion.Never
        })
      )
    },
    [offset, reduceMotion, stops]
  )

  const closedByUser = useCallback(() => {
    closing.current = true
    Keyboard.dismiss()
    onClose()
  }, [onClose])

  const closeFromDrag = useCallback(
    (velocity: number) => {
      'worklet'
      animateClose(velocity, true)
      runOnJS(closedByUser)()
    },
    [animateClose, closedByUser]
  )

  const requestClose = useCallback(() => {
    if (closing.current) {
      return
    }
    if (onDismissAttempt) {
      onDismissAttempt()
      return
    }
    animateClose(0, false)
    closedByUser()
  }, [animateClose, closedByUser, onDismissAttempt])

  const caught = useCallback(
    (to: SheetDetent, changed: boolean, askToDismiss: boolean) => {
      if (changed) {
        haptics.snapOrCommit()
      }
      if (to === 'medium') {
        Keyboard.dismiss()
      }
      setDetent(to)
      if (askToDismiss) {
        onDismissAttempt?.()
      }
    },
    [onDismissAttempt]
  )

  // At medium the content doesn't scroll: a drag on it resizes the sheet, as UIKit's does.
  const { gestures, scrollHandler, scrollY } = useSheetDrag({
    offset,
    scrim,
    exiting,
    stops,
    canClose,
    contentScrolls: detent === 'large',
    closeFromDrag,
    settle,
    caught
  })

  useEffect(() => {
    if (!mounted) {
      return
    }
    if (!open) {
      if (!closing.current) {
        closing.current = true
        Keyboard.dismiss()
        animateClose(0, false)
      }
      return
    }
    closing.current = false
    exiting.set(false)
    setDetent(openDetent)
    if (!shown.current) {
      shown.current = true
      offset.set(stops.full)
      fade.set(reduceMotion ? 0 : 1)
      scrollY.set(0)
    }
    const target = detentOffset(openDetent, stops)
    if (reduceMotion) {
      cancelAnimation(offset)
      offset.set(target)
      fade.set(withTiming(1, fadeTiming(duration.fast)))
      scrim.set(withTiming(1, fadeTiming(duration.fast)))
      return
    }
    fade.set(1)
    offset.set(
      withSpring(target, {
        ...spring.default,
        overshootClamping: true,
        reduceMotion: ReduceMotion.Never
      })
    )
    scrim.set(withTiming(1, fadeTiming(duration.base)))
    // Runs on open, close, and the screen-reader answer, which arrives after the first render.
  }, [open, mounted, screenReaderOn])

  const wasMounted = useRef(mounted)
  useEffect(() => {
    if (wasMounted.current && !mounted) {
      onExited?.()
    }
    wasMounted.current = mounted
  }, [mounted, onExited])

  // A rotation or split-screen change moves the detents under a sheet at rest.
  const detentNow = useRef(detent)
  useEffect(() => {
    detentNow.current = detent
  }, [detent])
  const lastStops = useRef(stops)
  useEffect(() => {
    if (lastStops.current === stops) {
      return
    }
    lastStops.current = stops
    if (shown.current && !closing.current) {
      offset.set(detentOffset(detentNow.current, stops))
    }
  }, [offset, stops])

  useEffect(() => {
    if (!mounted || !open) {
      return
    }
    const onShow = (height: number) => {
      setKeyboardInset(
        resolveBottomDrawerKeyboardInset({
          keyboardHeight: height,
          bottomInset: insets.bottom,
          fillAvailable: true,
          platform: hostOs()
        })
      )
      // As UIKit's sheets do, a medium sheet grows to large to make room for the keyboard.
      if (detentNow.current === 'medium') {
        moveTo('large')
      }
    }
    // The page sends no event for a keyboard already up; native metrics can be a keyboard leaving.
    const already = Platform.OS === 'web' ? currentSoftKeyboardHeight() : 0
    if (already > 0) {
      setKeyboardInset(already)
    }
    return subscribeSoftKeyboard(onShow, () => setKeyboardInset(0))
  }, [insets.bottom, mounted, moveTo, open])

  useBackClaim(
    mounted && open
      ? () => {
          requestClose()
          return true
        }
      : null
  )

  // Web has no worklet plugin, so animated styles list their inputs.
  const sheetStyle = useAnimatedStyle(
    () => ({ opacity: fade.get(), transform: [{ translateY: offset.get() }] }),
    [fade, offset]
  )
  const scrimStyle = useAnimatedStyle(() => ({ opacity: scrim.get() }), [scrim])

  if (!mounted) {
    return null
  }
  return (
    <Modal
      visible
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={requestClose}
    >
      {/* Inert while it leaves, so a second tap can't confirm or close twice. */}
      <GestureHandlerRootView style={styles.root} pointerEvents={open ? 'auto' : 'none'}>
        <Animated.View
          style={[styles.scrim, scrimStyle]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          aria-hidden
        >
          <Pressable style={StyleSheet.absoluteFill} onPress={requestClose} focusable={false} />
        </Animated.View>
        <Animated.View
          role="dialog"
          aria-modal
          aria-label={props.title}
          onAccessibilityEscape={requestClose}
          style={[styles.sheet, { height: stops.full }, sheetStyle]}
        >
          <GestureDetector gesture={gestures.header}>
            <Animated.View collapsable={false}>
              <View style={styles.grabberRow}>
                <View style={styles.grabber} />
              </View>
              <SheetBar {...props} onDismiss={requestClose} />
              {/* Tapping the grabber switches detents; screen readers get large, where everything scrolls. */}
              <Pressable
                style={styles.grabberTarget}
                onPress={() => moveTo(detent === 'large' ? 'medium' : 'large')}
                focusable={false}
                accessibilityElementsHidden
                importantForAccessibility="no"
                aria-hidden
              />
            </Animated.View>
          </GestureDetector>
          <GestureDetector gesture={gestures.content}>
            <Animated.View style={styles.body} collapsable={false}>
              <GestureDetector gesture={gestures.scroll}>
                <Animated.ScrollView
                  scrollEnabled={detent === 'large'}
                  bounces={false}
                  keyboardShouldPersistTaps="handled"
                  onScroll={scrollHandler}
                  scrollEventThrottle={16}
                  contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, keyboardInset) }}
                >
                  {children}
                </Animated.ScrollView>
              </GestureDetector>
            </Animated.View>
          </GestureDetector>
          {/* Fills the gap a pull above large opens under the sheet. */}
          <View style={[styles.below, { height: stops.full }]} />
        </Animated.View>
      </GestureHandlerRootView>
    </Modal>
  )
}

const sheet = uiStyleSheet(({ colors }) => ({
  root: { flex: 1 },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: colors.overlay },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: colors.popover,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl
  },
  grabberRow: { height: GRABBER_ROW, alignItems: 'center', paddingTop: space[2] },
  grabber: {
    width: GRABBER_WIDTH,
    height: GRABBER_HEIGHT,
    borderRadius: radius.full,
    backgroundColor: colors.input
  },
  grabberTarget: {
    position: 'absolute',
    top: 0,
    left: '50%',
    marginLeft: -GRABBER_TARGET / 2,
    width: GRABBER_TARGET,
    height: GRABBER_TARGET
  },
  body: { flex: 1 },
  below: { position: 'absolute', top: '100%', left: 0, right: 0, backgroundColor: colors.popover }
}))
