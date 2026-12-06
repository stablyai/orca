import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  View as RNView,
  useWindowDimensions,
  ScrollView,
  Keyboard,
  Modal,
  Platform,
  StyleSheet,
  type ScrollViewInstance
} from 'react-native'
import { GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler'
import Animated, { useSharedValue, useAnimatedStyle, withTiming } from 'react-native-reanimated'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { resolveBottomDrawerFillHeight } from './bottom-drawer-fill-height'
import { resolveBottomDrawerKeyboardInset } from './bottom-drawer-keyboard-inset'
import { AutoHeight } from '../motion/AutoHeight'
import {
  bottomDrawerOffset,
  bottomDrawerScrim,
  bottomDrawerTravel
} from './bottom-drawer-drag-motion'
import {
  useBottomDrawerModalHost,
  useBottomDrawerModalHostBackClaim
} from './bottom-drawer-modal-host-scope'
import { useResponsiveLayout } from '../../layout/responsive-layout'
import { useWindowSafeAreaInsets } from '../../layout/side-safe-area'
import { useBackClaim } from '../../navigation/use-back-claim'
import {
  currentSoftKeyboardHeight,
  subscribeSoftKeyboard
} from '../../platform/keyboard/keyboard-occlusion'
import { hostOs } from '../../platform/host-os'
import { hideDrawer, showDrawer, useBottomDrawerDrag } from './use-bottom-drawer-drag'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { cn, Pressable, View } from '../../ui/primitives'

// Paper's grabber row: a 32×4 handle 8 from the top of a 20 row.
const HANDLE_AREA_HEIGHT = 20

export type MountedBottomDrawerProps = {
  visible: boolean
  onClose: () => void
  onHidden: () => void
  children: ReactNode
  dragContentToDismiss?: boolean
  contentScrollable?: boolean
  fillAvailable?: boolean
  // Pinned-under sheet preserves size but must not receive touches, backdrop or keyboard lift.
  interactive?: boolean
  /** False holds the sheet up while it works: Back, the backdrop and drags leave it in place. */
  dismissible?: boolean
  zIndex?: number
  /** When this changes to a non-null value the content scrolls back to its top, e.g. a new page. */
  scrollResetKey?: string | null
  /** False leaves the screen behind undimmed, for a sheet whose changes show there. */
  dimsBackground?: boolean
  /** False drops the 16 pt side inset, for content that keeps Paper's own 16 margins. */
  inset?: boolean
}

export function MountedBottomDrawer({
  visible,
  onClose,
  onHidden,
  children,
  dragContentToDismiss = true,
  contentScrollable = true,
  fillAvailable = false,
  interactive = true,
  dismissible = true,
  zIndex = 1000,
  scrollResetKey = null,
  dimsBackground = true,
  // Named apart from the keyboard inset below.
  inset: sideInset = true
}: MountedBottomDrawerProps) {
  const t = useMobileTranslation()
  const progress = useSharedValue(0)
  const fade = useSharedValue(0)
  const reducedMotion = useReduceMotion()
  const motion = useMemo(() => ({ progress, fade, reducedMotion }), [progress, fade, reducedMotion])
  const keyboardOffset = useSharedValue(0)
  const scrollOffsetY = useSharedValue(0)
  const scrollRef = useRef<ScrollViewInstance>(null)
  useEffect(() => {
    if (scrollResetKey !== null) {
      scrollRef.current?.scrollTo({ y: 0, animated: false })
      scrollOffsetY.value = 0
    }
  }, [scrollOffsetY, scrollResetKey])
  // Use React layout inset for fill height shrink plus lift; translation alone can cross status-bar gap.
  const [keyboardInset, setKeyboardInset] = useState(0)
  const { height: screenHeight } = useWindowDimensions()
  const sheetHeight = useSharedValue(screenHeight)
  const insets = useWindowSafeAreaInsets()
  // Cap/center tablet width while retaining phone’s bottom anchor and drag/keyboard transforms.
  const { isWideLayout, modalMaxWidth } = useResponsiveLayout()
  const insideModalHost = useBottomDrawerModalHost() !== null
  const fillHeight = fillAvailable
    ? resolveBottomDrawerFillHeight({
        screenHeight,
        topInset: insets.top,
        keyboardInset,
        topGap: spacing.lg
      })
    : undefined

  // Remount on picker handback to heal stale native view binding; unchanged/nudged shared-value writes cannot repaint (device-verified).
  // Pinned sheet holds target progress while covered; seed fresh view from authoritative shared values because swap 166ms precedes enter animation 180ms.
  const [windowEpoch, setWindowEpoch] = useState(0)
  const wasInteractiveRef = useRef(interactive)
  useEffect(() => {
    const tookWindowBack = visible && interactive && !wasInteractiveRef.current
    wasInteractiveRef.current = interactive
    if (!tookWindowBack) {
      return
    }
    showDrawer(motion)
    // Pages have no native binding to heal, and a remount there paints one empty frame of the sheet.
    if (Platform.OS !== 'web') {
      setWindowEpoch((epoch) => epoch + 1)
    }
  }, [interactive, visible])

  useEffect(() => {
    // Both directions run from wherever the sheet is, so a reopen mid-close never jumps.
    if (visible) {
      scrollOffsetY.value = 0
      showDrawer(motion)
    } else {
      Keyboard.dismiss()
      setKeyboardInset(0)
      hideDrawer(motion, onHidden)
    }
  }, [onHidden, visible])

  // Use keyboard seam events: iOS Modal ignores KAV and Android useAnimatedKeyboard needs adjustNothing; page seam uses shell measurements.
  useEffect(() => {
    // Only top interactive sheet owns keyboard inset/lift; pinned-under sheet stays laid out without moving.
    if (!visible || !interactive) {
      keyboardOffset.value = 0
      setKeyboardInset(0)
      return
    }

    function applyKeyboardHeight(keyboardHeight: number, duration = 0): void {
      const inset = resolveBottomDrawerKeyboardInset({
        keyboardHeight,
        bottomInset: insets.bottom,
        fillAvailable,
        platform: hostOs()
      })
      setKeyboardInset(inset)
      if (duration > 0) {
        keyboardOffset.value = withTiming(inset, { duration })
      } else {
        keyboardOffset.value = inset
      }
    }

    // Seed fill sheets (autoFocus may precede listeners) and page sheets (focus moving under an open IME sends no event); native content sheets own a Modal window, where stale metrics would stick.
    if (fillAvailable || Platform.OS === 'web') {
      const existing = currentSoftKeyboardHeight()
      if (existing > 0) {
        applyKeyboardHeight(existing)
      }
    }

    const unsubscribe = subscribeSoftKeyboard(
      (height, duration) => {
        applyKeyboardHeight(height, duration || 250)
      },
      (duration) => {
        setKeyboardInset(0)
        keyboardOffset.value = withTiming(0, { duration: duration || 250 })
      }
    )

    return () => {
      unsubscribe()
      keyboardOffset.value = 0
      setKeyboardInset(0)
    }
  }, [visible, interactive, insets.bottom, fillAvailable])

  const dismiss = useCallback(() => {
    // Never restart hide mid-close: cancellation prevents onHidden and leaves invisible Modal swallowing taps (Android Back).
    if (!visible || !dismissible) {
      return
    }
    Keyboard.dismiss()
    hideDrawer(motion, onClose)
  }, [dismissible, onClose, motion, visible])

  // Top interactive sheet claims native/shell Back so Android closes drawer rather than screen; pinned-under sheet never owns key.
  useBackClaim(
    visible && interactive
      ? () => {
          dismiss()
          return true
        }
      : null
  )
  useBottomDrawerModalHostBackClaim(visible && interactive ? dismiss : null)

  const { scrollHandler, scrollGesture, handlePanGesture, contentPanGesture } = useBottomDrawerDrag(
    { ...motion, sheetHeight, screenHeight, scrollOffsetY, onDismiss: onClose, dismissible }
  )

  const drawerStyle = useAnimatedStyle(() => {
    // Fill layout already shrinks/lifts via inset and marginBottom; subtracting keyboardOffset again hides dock under keys.
    const keyboardShift = fillAvailable ? 0 : keyboardOffset.value
    const travel = bottomDrawerTravel(sheetHeight.value, screenHeight)
    return {
      opacity: fade.value,
      transform: [{ translateY: bottomDrawerOffset(progress.value, travel) - keyboardShift }]
    }
  }, [progress, fade, keyboardOffset, screenHeight, fillAvailable, sheetHeight])

  const backdropStyle = useAnimatedStyle(() => {
    const travel = bottomDrawerTravel(sheetHeight.value, screenHeight)
    return { opacity: fade.value * bottomDrawerScrim(progress.value, travel, sheetHeight.value) }
  }, [progress, fade, sheetHeight, screenHeight])

  // Use full-screen native Modal (own/shared) to escape nested ScrollView clipping; progress drives animationType:none so exit finishes before unmount.
  const handle = (
    <GestureDetector gesture={handlePanGesture}>
      {/* Drag only: the backdrop is the one "Dismiss drawer" button a screen reader meets. */}
      <Animated.View
        collapsable={false}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        aria-hidden
      >
        <View className="h-5 items-center pt-2">
          <View className="h-1 w-8 rounded-full bg-input" />
        </View>
      </Animated.View>
    </GestureDetector>
  )

  const content = !contentScrollable ? (
    <View className={cn(fillAvailable ? 'flex-1' : 'min-h-0 shrink', sideInset && 'px-4')}>
      {children}
    </View>
  ) : dragContentToDismiss ? (
    <GestureDetector gesture={contentPanGesture}>
      <Animated.View collapsable={false} style={styles.scrollFrame}>
        <GestureDetector gesture={scrollGesture}>
          <Animated.ScrollView
            ref={scrollRef}
            bounces={false}
            keyboardShouldPersistTaps="handled"
            onScroll={scrollHandler}
            scrollEventThrottle={16}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={sideInset ? styles.content : undefined}
          >
            {children}
          </Animated.ScrollView>
        </GestureDetector>
      </Animated.View>
    </GestureDetector>
  ) : (
    <ScrollView
      ref={scrollRef}
      bounces={false}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      contentContainerStyle={sideInset ? styles.content : undefined}
    >
      {children}
    </ScrollView>
  )

  // A content-sized sheet rides the keyboard by translation, so its cap gives that lift back; fill sheets shrink via fillHeight.
  const sheetMaxHeight = Math.max(
    0,
    screenHeight - insets.top - spacing.lg - (fillAvailable ? 0 : keyboardInset)
  )
  // Content-sized sheets ease to a new height when what they show changes; fill sheets have a fixed one.
  const contentCap = Math.max(0, sheetMaxHeight - (insets.bottom + spacing.lg) - HANDLE_AREA_HEIGHT)
  const body = (
    <>
      {handle}
      {fillAvailable ? content : <AutoHeight maxHeight={contentCap}>{content}</AutoHeight>}
    </>
  )

  const overlay = (
    <Animated.View
      pointerEvents={visible && interactive ? 'auto' : 'none'}
      style={[styles.overlay, { zIndex, elevation: zIndex }]}
      accessibilityViewIsModal={interactive}
      aria-modal={interactive}
      onAccessibilityEscape={interactive ? dismiss : undefined}
    >
      <GestureHandlerRootView style={styles.root}>
        {/* A pinned-under sheet keeps its dim, so a sheet stacked over it deepens the dim instead of flashing it. */}
        <Animated.View style={[StyleSheet.absoluteFill, backdropStyle]}>
          {dimsBackground ? <View className="absolute inset-0 bg-overlay" /> : null}
          {/* Sheets carry no close button, so the dimmed backdrop is the screen reader's way out. */}
          {interactive ? (
            <Pressable
              className="absolute inset-0"
              onPress={dismiss}
              accessibilityRole="button"
              accessibilityLabel={t(
                'components.mountedBottomDrawer.dismissDrawer',
                'Dismiss drawer'
              )}
            />
          ) : null}
        </Animated.View>

        <RNView
          style={[
            styles.anchor,
            isWideLayout && styles.anchorWide,
            { paddingLeft: insets.left, paddingRight: insets.right }
          ]}
          pointerEvents="box-none"
        >
          <Animated.View
            // Why: remount per window hand-back — see the windowEpoch effect.
            key={windowEpoch}
            // The sheet names itself so a check can find it without reading its styling.
            testID="bottom-drawer-sheet"
            style={[
              styles.drawer,
              {
                maxWidth: isWideLayout ? modalMaxWidth : undefined,
                maxHeight: sheetMaxHeight,
                // Fill shrinks height and adds marginBottom to align bottom above keys; content-sized mode retains translateY shift.
                height: fillHeight,
                marginBottom: fillAvailable ? keyboardInset : 0
              },
              drawerStyle
            ]}
            onLayout={(event) => {
              sheetHeight.value = event.nativeEvent.layout.height
            }}
          >
            {/* Paper's custom sheet: popover, 28 top corners, modal shadow cast upwards. */}
            <View
              className={cn(
                'rounded-t-xl bg-popover shadow-sheet',
                fillAvailable ? 'flex-1 overflow-hidden' : 'min-h-0 shrink'
              )}
              style={{
                paddingBottom:
                  fillAvailable && keyboardInset > 0 ? spacing.sm : insets.bottom + spacing.lg
              }}
            >
              {body}
            </View>
            {/* Covers the gap under the sheet while it is pulled up past its rest, and the ring's lower edge. */}
            <View className="absolute top-full right-0 left-0 h-[500px] bg-popover" />
          </Animated.View>
        </RNView>
      </GestureHandlerRootView>
    </Animated.View>
  )

  // Shared host owns sole Modal/Android Back; nested Modal would restore iOS presentation race.
  if (insideModalHost) {
    return overlay
  }

  return (
    <Modal visible transparent animationType="none" statusBarTranslucent onRequestClose={dismiss}>
      {overlay}
    </Modal>
  )
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFill },
  root: { flex: 1 },
  anchor: { flex: 1, justifyContent: 'flex-end' },
  anchorWide: { alignItems: 'center' },
  drawer: { width: '100%' },
  // Lets the drag wrapper give up height to the sheet's max, so its ScrollView scrolls.
  scrollFrame: { flexShrink: 1, minHeight: 0 },
  // Content sits at the 16 inset inside the scroll view, so Paper's full-bleed rows can reach the edges.
  content: { paddingHorizontal: 16 }
})
