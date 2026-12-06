import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Keyboard, Modal, StyleSheet, View as RNView, useWindowDimensions } from 'react-native'
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler'
import Animated, {
  runOnJS,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withSpring
} from 'react-native-reanimated'
import {
  bottomDrawerOffset,
  bottomDrawerScrim,
  bottomDrawerTravel,
  shouldDismissBottomDrawer
} from '../../components/bottom-drawer/bottom-drawer-drag-motion'
import { resolveBottomDrawerKeyboardInset } from '../../components/bottom-drawer/bottom-drawer-keyboard-inset'
import {
  InsideBottomDrawerContext,
  useBottomDrawerModalHost,
  useBottomDrawerModalHostBackClaim
} from '../../components/bottom-drawer/bottom-drawer-modal-host-scope'
import { resolveBottomDrawerMounted } from '../../components/bottom-drawer/bottom-drawer-mount-state'
import {
  hideDrawer,
  showDrawer,
  useDrawerDrag
} from '../../components/bottom-drawer/use-bottom-drawer-drag'
import { SheetPageScrollContext } from '../../components/nav-bar/sheet-page-scroll'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { useWindowSafeAreaInsets } from '../../layout/side-safe-area'
import { useBackClaim } from '../../navigation/use-back-claim'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { hostOs } from '../../platform/host-os'
import {
  currentSoftKeyboardHeight,
  subscribeSoftKeyboard
} from '../../platform/keyboard/keyboard-occlusion'
import { Pressable, View } from '../primitives'
import { spring } from '../motion'

// Paper Components › Sheet: the custom bottom sheet (the page has no native formSheet). Popover
// surface, 28 top corners, a 32×4 grabber in a 20 row, overlay scrim. Drag, keyboard, Back and the
// shared modal host come from BottomDrawer's modules; only the chrome and open motion are Paper's.

// Medium is half the screen (437 of 874); large leaves the status bar showing (874 − 62).
export type SheetDetent = 'medium' | 'large'

export type SheetProps = {
  visible: boolean
  // Called once the sheet has gone after a swipe, scrim tap or Back.
  onClose: () => void
  // Runs after the sheet has unmounted.
  onAfterClose?: () => void
  detent?: SheetDetent
  // A SheetHeader; it is part of the grabber's drag area.
  header?: ReactNode
  // Unsaved changes: swipe, scrim tap and Back call onRequestDismiss (show a confirm) instead of closing.
  dirty?: boolean
  onRequestDismiss?: () => void
  // False while a commit is in flight: nothing closes it.
  dismissible?: boolean
  children: ReactNode
  testID?: string
}

export function Sheet({
  visible,
  onClose,
  onAfterClose,
  detent = 'medium',
  header,
  dirty = false,
  onRequestDismiss,
  dismissible = true,
  children,
  testID
}: SheetProps) {
  const [mounted, setMounted] = useState(visible)
  const shownOrClosing = resolveBottomDrawerMounted(visible, mounted)
  if (shownOrClosing !== mounted) {
    setMounted(shownOrClosing)
  }
  const afterClose = useRef(onAfterClose)
  useEffect(() => {
    afterClose.current = onAfterClose
  })
  const visibleRef = useRef(visible)
  useEffect(() => {
    visibleRef.current = visible
  })
  const handleHidden = useCallback(() => {
    if (!visibleRef.current) {
      setMounted(false)
      afterClose.current?.()
    }
  }, [])

  const host = useBottomDrawerModalHost()
  const holdHost = host?.hold
  useLayoutEffect(
    () => (holdHost && shownOrClosing ? holdHost() : undefined),
    [holdHost, shownOrClosing]
  )
  if (!shownOrClosing || host?.shown === false) {
    return null
  }
  return (
    <MountedSheet
      visible={visible}
      onClose={onClose}
      onHidden={handleHidden}
      detent={detent}
      header={header}
      dirty={dirty}
      onRequestDismiss={onRequestDismiss}
      dismissible={dismissible}
      insideHost={host !== null}
      testID={testID}
    >
      {children}
    </MountedSheet>
  )
}

function MountedSheet({
  visible,
  onClose,
  onHidden,
  detent,
  header,
  dirty,
  onRequestDismiss,
  dismissible,
  insideHost,
  children,
  testID
}: {
  visible: boolean
  onClose: () => void
  onHidden: () => void
  detent: SheetDetent
  header: ReactNode
  dirty: boolean
  onRequestDismiss: (() => void) | undefined
  dismissible: boolean
  insideHost: boolean
  children: ReactNode
  testID: string | undefined
}) {
  const t = useMobileTranslation()
  const reducedMotion = useReduceMotion()
  const { height: screenHeight } = useWindowDimensions()
  const insets = useWindowSafeAreaInsets()
  const { isWideLayout, modalMaxWidth } = useResponsiveLayout()
  const progress = useSharedValue(0)
  const fade = useSharedValue(0)
  const motion = { progress, fade, reducedMotion }
  const [keyboardInset, setKeyboardInset] = useState(0)
  const detentHeight = detent === 'large' ? screenHeight - insets.top : Math.round(screenHeight / 2)
  const height = Math.max(0, Math.min(detentHeight, screenHeight - insets.top) - keyboardInset)
  const sheetHeight = useSharedValue(height)
  const scrollOffsetY = useSharedValue(0)

  useEffect(() => {
    if (visible) {
      scrollOffsetY.value = 0
      if (reducedMotion) {
        showDrawer(motion)
      } else {
        fade.value = 1
        // spring.default, clamped: the sheet top is a hard edge.
        progress.value = withSpring(1, { ...spring.default, overshootClamping: true })
      }
    } else {
      Keyboard.dismiss()
      setKeyboardInset(0)
      hideDrawer(motion, onHidden)
    }
  }, [onHidden, visible])

  useEffect(() => {
    if (!visible) {
      return
    }
    function apply(keyboardHeight: number): void {
      setKeyboardInset(
        resolveBottomDrawerKeyboardInset({
          keyboardHeight,
          bottomInset: insets.bottom,
          fillAvailable: true,
          platform: hostOs()
        })
      )
    }
    const existing = currentSoftKeyboardHeight()
    if (existing > 0) {
      apply(existing)
    }
    const unsubscribe = subscribeSoftKeyboard(
      (keyboardHeight) => apply(keyboardHeight),
      () => setKeyboardInset(0)
    )
    return () => {
      unsubscribe()
      setKeyboardInset(0)
    }
  }, [visible, insets.bottom])

  const close = useCallback(() => {
    // Never restart a hide mid-close: its onHidden would be cancelled.
    if (!visible || !dismissible) {
      return
    }
    Keyboard.dismiss()
    hideDrawer(motion, onClose)
  }, [dismissible, onClose, visible, reducedMotion])
  const askToDismiss = useCallback(() => onRequestDismiss?.(), [onRequestDismiss])
  const requestDismiss = useCallback(() => {
    if (!dismissible) {
      return
    }
    if (dirty) {
      askToDismiss()
      return
    }
    close()
  }, [askToDismiss, close, dirty, dismissible])

  useBackClaim(
    visible
      ? () => {
          requestDismiss()
          return true
        }
      : null
  )
  useBottomDrawerModalHostBackClaim(visible ? requestDismiss : null)

  const drag = useDrawerDrag({
    ...motion,
    extent: sheetHeight,
    screenExtent: screenHeight,
    onDismiss: onClose
  })
  // With unsaved changes a swipe past the dismiss point springs back and asks instead.
  const release = (velocity: number) => {
    'worklet'
    if (dirty && drag.dragging.value) {
      const travel = bottomDrawerTravel(sheetHeight.value, screenHeight)
      const offset = bottomDrawerOffset(progress.value, travel)
      if (shouldDismissBottomDrawer(offset, velocity, sheetHeight.value)) {
        drag.settle(velocity)
        runOnJS(askToDismiss)()
        return
      }
    }
    drag.release(velocity)
  }
  const scrollHandler = useAnimatedScrollHandler((event) => {
    scrollOffsetY.value = Math.max(event.contentOffset.y, 0)
  })
  const scrollGesture = Gesture.Native()
  const handlePan = Gesture.Pan()
    .activeOffsetY([-8, 8])
    .simultaneousWithExternalGesture(scrollGesture)
    .onBegin(() => {
      if (dismissible) {
        drag.begin()
      }
    })
    .onUpdate((event) => {
      if (dismissible) {
        drag.follow(event.translationY)
      }
    })
    .onEnd((event) => {
      if (dismissible) {
        release(event.velocityY)
      }
    })
  const contentPan = Gesture.Pan()
    .activeOffsetY([-8, 8])
    .simultaneousWithExternalGesture(scrollGesture)
    .onBegin(() => {
      if (dismissible) {
        drag.begin()
      }
    })
    .onUpdate((event) => {
      if (!dismissible) {
        return
      }
      // Scrolled content returns to its top before a downward drag takes the sheet.
      if (scrollOffsetY.value > 1) {
        if (drag.dragging.value) {
          drag.settle(0)
        }
        return
      }
      drag.follow(event.translationY)
    })
    .onEnd((event) => {
      if (dismissible) {
        release(event.velocityY)
      }
    })

  const sheetStyle = useAnimatedStyle(() => {
    const travel = bottomDrawerTravel(sheetHeight.value, screenHeight)
    return {
      opacity: fade.value,
      transform: [{ translateY: bottomDrawerOffset(progress.value, travel) }]
    }
  }, [progress, fade, sheetHeight, screenHeight])
  const scrimStyle = useAnimatedStyle(() => {
    const travel = bottomDrawerTravel(sheetHeight.value, screenHeight)
    return { opacity: fade.value * bottomDrawerScrim(progress.value, travel, sheetHeight.value) }
  }, [progress, fade, sheetHeight, screenHeight])

  const overlay = (
    <Animated.View
      pointerEvents={visible ? 'auto' : 'none'}
      style={styles.overlay}
      accessibilityViewIsModal
      aria-modal
      onAccessibilityEscape={requestDismiss}
    >
      <GestureHandlerRootView style={styles.fill}>
        <Animated.View style={[StyleSheet.absoluteFill, scrimStyle]}>
          {/* The sheet has no close button of its own, so the scrim is the screen reader's way out. */}
          <Pressable
            className="absolute inset-0 bg-overlay"
            onPress={requestDismiss}
            accessibilityRole="button"
            accessibilityLabel={t('components.mountedBottomDrawer.dismissDrawer', 'Dismiss drawer')}
          />
        </Animated.View>
        <RNView
          pointerEvents="box-none"
          style={[
            styles.anchor,
            isWideLayout && styles.anchorWide,
            { paddingLeft: insets.left, paddingRight: insets.right }
          ]}
        >
          <Animated.View
            testID={testID ?? 'bottom-drawer-sheet'}
            onLayout={(event) => {
              sheetHeight.value = event.nativeEvent.layout.height
            }}
            style={[
              styles.sheet,
              {
                height,
                maxWidth: isWideLayout ? modalMaxWidth : undefined,
                marginBottom: keyboardInset
              },
              sheetStyle
            ]}
          >
            {/* Covers the gap under the sheet while it is pulled up past its rest. */}
            <View className="absolute top-full right-0 left-0 h-[500px] bg-popover" />
            <View className="flex-1 overflow-hidden rounded-t-xl bg-popover">
              <GestureDetector gesture={handlePan}>
                <Animated.View collapsable={false}>
                  <View
                    className="h-5 items-center pt-2"
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                    aria-hidden
                  >
                    <View className="h-1 w-8 rounded-full bg-input" />
                  </View>
                  {header}
                </Animated.View>
              </GestureDetector>
              <GestureDetector gesture={contentPan}>
                <Animated.View collapsable={false} style={styles.fill}>
                  <GestureDetector gesture={scrollGesture}>
                    <Animated.ScrollView
                      bounces={false}
                      keyboardShouldPersistTaps="handled"
                      onScroll={scrollHandler}
                      scrollEventThrottle={16}
                      showsVerticalScrollIndicator={false}
                      contentContainerStyle={{ paddingBottom: insets.bottom }}
                    >
                      <SheetPageScrollContext.Provider value={null}>
                        <InsideBottomDrawerContext.Provider value={true}>
                          {children}
                        </InsideBottomDrawerContext.Provider>
                      </SheetPageScrollContext.Provider>
                    </Animated.ScrollView>
                  </GestureDetector>
                </Animated.View>
              </GestureDetector>
            </View>
          </Animated.View>
        </RNView>
      </GestureHandlerRootView>
    </Animated.View>
  )

  // The shared host owns the one native Modal (iOS can't present over a sibling Modal).
  if (insideHost) {
    return overlay
  }
  return (
    <Modal
      visible
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={requestDismiss}
    >
      {overlay}
    </Modal>
  )
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFill, zIndex: 1000, elevation: 1000 },
  fill: { flex: 1 },
  anchor: { flex: 1, justifyContent: 'flex-end' },
  anchorWide: { alignItems: 'center' },
  sheet: { width: '100%' }
})
