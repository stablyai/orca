import { ArrowUpFromLine, X } from 'lucide-react-native'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import { Gesture, GestureDetector } from 'react-native-gesture-handler'
import Animated, {
  cancelAnimation,
  ReduceMotion,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming
} from 'react-native-reanimated'
import { MotionView } from '../components/motion/css-transition'
import { MOTION_ROLES } from '../components/motion/motion-roles'
import { useMotionState } from '../components/motion/page-motion'
import { EASE_OUT } from '../components/motion/sheet-motion-values'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import { radii, spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { MENU_SHADOW } from '../ui/theme/ui-theme'

const { toastIn } = MOTION_ROLES
const LIGHT_RIM = 'inset 0px 1px 0px #ffffff, inset 0px 0px 0px 1px rgba(255, 255, 255, 0.9)'
const SWIPE_DURATION_MS = 160
const SWIPE_DISMISS_RATIO = 0.25
const SWIPE_FLICK_VELOCITY = 800
const SWIPE_TAP_GUARD_MS = 300

export function AppUpdateCard(props: {
  onPress: () => void
  onDismiss: () => boolean | Promise<boolean> | void
  onHeightChange?: (height: number) => void
}) {
  const { onDismiss, onHeightChange, onPress } = props
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const reduceMotion = useReduceMotion()

  const [arrived, setArrived] = useState(false)
  useEffect(() => {
    setArrived(true)
  }, [])
  const enterMotion = useMotionState(
    {
      opacity: arrived ? 1 : 0,
      translateY: arrived ? 0 : toastIn.fromTranslateY
    },
    { duration: toastIn.ms, curve: EASE_OUT }
  )

  const translateX = useSharedValue(0)
  const width = useSharedValue(0)
  const exiting = useSharedValue(false)
  const reduced = useSharedValue(reduceMotion)
  useEffect(() => {
    reduced.value = reduceMotion
  }, [reduced, reduceMotion])
  const onHeightChangeRef = useRef(onHeightChange)
  useEffect(() => {
    onHeightChangeRef.current = onHeightChange
  }, [onHeightChange])
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      cancelAnimation(translateX)
      onHeightChangeRef.current?.(0)
    }
  }, [translateX])

  const swipingRef = useRef(false)
  const dragEndedAtRef = useRef(0)
  const markSwipeStart = useCallback(() => {
    swipingRef.current = true
    dragEndedAtRef.current = 0
  }, [])
  const markSwipeEnd = useCallback(() => {
    if (swipingRef.current) {
      dragEndedAtRef.current = Date.now()
      swipingRef.current = false
    }
  }, [])

  const restoreCard = useCallback(() => {
    if (!mountedRef.current) {
      return
    }
    exiting.value = false
    const duration = reduced.value ? 0 : SWIPE_DURATION_MS
    translateX.value = withTiming(0, { duration, reduceMotion: ReduceMotion.Never })
  }, [exiting, reduced, translateX])

  const commitDismiss = useCallback(() => {
    try {
      const result = onDismiss()
      if (result === false) {
        restoreCard()
        return
      }
      if (typeof result === 'object' && result !== null) {
        void result.then(
          (dismissed) => {
            if (dismissed === false) {
              restoreCard()
            }
          },
          () => {
            restoreCard()
          }
        )
      }
    } catch {
      restoreCard()
    }
  }, [onDismiss, restoreCard])

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-10, 10])
        .failOffsetY([-12, 12])
        .onStart(() => {
          runOnJS(markSwipeStart)()
        })
        .onUpdate((event) => {
          if (exiting.value) {
            return
          }
          translateX.value = event.translationX
        })
        .onEnd((event, success) => {
          if (exiting.value) {
            return
          }
          const duration = reduced.value ? 0 : SWIPE_DURATION_MS
          if (!success) {
            translateX.value = withTiming(0, { duration, reduceMotion: ReduceMotion.Never })
            return
          }
          const pastDistance = Math.abs(event.translationX) > width.value * SWIPE_DISMISS_RATIO
          const flicked =
            Math.abs(event.velocityX) > SWIPE_FLICK_VELOCITY &&
            event.translationX * event.velocityX > 0
          if (pastDistance || flicked) {
            exiting.value = true
            const direction = Math.sign(event.translationX || event.velocityX) || 1
            translateX.value = withTiming(
              direction * (width.value + 24),
              { duration, reduceMotion: ReduceMotion.Never },
              (finished) => {
                'worklet'
                if (finished) {
                  runOnJS(commitDismiss)()
                } else {
                  runOnJS(restoreCard)()
                }
              }
            )
            return
          }
          translateX.value = withTiming(0, { duration, reduceMotion: ReduceMotion.Never })
        })
        .onFinalize(() => {
          runOnJS(markSwipeEnd)()
        }),
    [commitDismiss, exiting, markSwipeEnd, markSwipeStart, reduced, restoreCard, translateX, width]
  )

  const swipeStyle = useAnimatedStyle(
    () => ({ transform: [{ translateX: translateX.value }] }),
    [translateX]
  )

  const handlePress = () => {
    if (
      swipingRef.current ||
      exiting.value ||
      Date.now() - dragEndedAtRef.current < SWIPE_TAP_GUARD_MS
    ) {
      return
    }
    onPress()
  }

  const title = t('home.appUpdateCard.title', 'Update available')
  const dismissLabel = t('home.appUpdateCard.dismissAccessibilityLabel', 'Dismiss update notice')

  return (
    <View
      onAccessibilityEscape={commitDismiss}
      onLayout={(event) => {
        width.value = event.nativeEvent.layout.width
        onHeightChange?.(event.nativeEvent.layout.height)
      }}
    >
      <MotionView ref={enterMotion.ref} style={enterMotion.style}>
        <GestureDetector gesture={pan} touchAction="pan-y">
          <Animated.View collapsable={false} style={[styles.card, swipeStyle]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(
                'home.appUpdateCard.updateAccessibilityLabel',
                'Update available, tap to update'
              )}
              accessibilityActions={[{ name: 'dismiss', label: dismissLabel }]}
              onAccessibilityAction={(event) => {
                if (event.nativeEvent.actionName === 'dismiss') {
                  commitDismiss()
                }
              }}
              style={({ pressed }) => [styles.cardMain, pressed && styles.cardPressed]}
              onPress={handlePress}
            >
              <ArrowUpFromLine size={20} color={colors.accentBlue} />
              <Text style={styles.title}>{title}</Text>
              <View style={styles.updateButton}>
                <Text style={styles.updateLabel}>{t('home.appUpdateCard.update', 'Update')}</Text>
              </View>
            </Pressable>
            {Platform.OS === 'web' ? (
              <WebDismissButton label={dismissLabel} onDismiss={commitDismiss} />
            ) : null}
          </Animated.View>
        </GestureDetector>
      </MotionView>
    </View>
  )
}

function WebDismissButton(props: { label: string; onDismiss: () => void }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const [focused, setFocused] = useState(false)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={[styles.webDismissButton, focused && styles.webDismissFocused]}
      onPress={props.onDismiss}
    >
      {focused ? <X size={16} color={colors.textPrimary} /> : null}
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors, scheme) => ({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 58,
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup,
    ...(scheme === 'dark'
      ? Platform.OS === 'android'
        ? { borderWidth: 0 }
        : {
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: 'rgba(255, 255, 255, 0.16)',
            boxShadow: 'inset 0px 1px 0px rgba(255, 255, 255, 0.14)'
          }
      : Platform.OS === 'android'
        ? {
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: 'rgba(0, 0, 0, 0.08)'
          }
        : {
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: 'rgba(0, 0, 0, 0.06)',
            boxShadow: `${LIGHT_RIM}, ${MENU_SHADOW}`
          })
  },
  cardMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radii.surface
  },
  cardPressed: { backgroundColor: colors.translucentFill },
  title: { flex: 1, minWidth: 0, color: colors.textPrimary, fontSize: 15, fontWeight: '600' },
  updateButton: {
    minHeight: 32,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radii.control,
    backgroundColor: colors.translucentFill
  },
  updateLabel: { color: colors.textPrimary, fontSize: 15, fontWeight: '600' },
  webDismissButton: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 1,
    height: 1,
    overflow: 'hidden',
    opacity: 0
  },
  webDismissFocused: {
    position: 'relative',
    width: 32,
    height: 32,
    flexShrink: 0,
    marginLeft: spacing.xsm,
    marginRight: spacing.md,
    borderRadius: radii.control,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.sheetGroup,
    borderWidth: 2,
    borderColor: colors.accentBlue,
    opacity: 1
  }
}))
