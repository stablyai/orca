import { useEffect, useMemo, useRef, type ComponentType } from 'react'
import {
  Animated,
  Easing,
  Modal,
  Platform,
  Pressable,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { ChevronLeft, ChevronRight, X } from 'lucide-react-native'
import { useWindowSafeAreaInsets } from '../../../layout/side-safe-area'
import { feedback, radii, spacing } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { PanZoomSize } from '../../../../../src/shared/document-preview/pan-zoom-view'
import { MobilePanZoomImage } from './MobilePanZoomImage'
import {
  IMAGE_VIEWER_DISMISS_MS,
  IMAGE_VIEWER_FADE_DISTANCE,
  imageViewerDismissTarget,
  shouldDismissImageViewer
} from '../../../components/image-viewer-swipe'
import {
  REDUCED_MOTION_DISMISS_FADE_MS,
  REDUCED_MOTION_FADE_MS,
  SHEET_CURVE
} from '../../../components/motion/sheet-motion-values'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'
import type { MobilePanZoomDismiss } from './use-mobile-pan-zoom'
import { useBackClaim } from '../../../navigation/use-back-claim'

const VIEWER_EASING = Easing.bezier(...SHEET_CURVE)
const VIEWER_OPEN_MS = 250
const VIEWER_CLOSE_MS = 200
// Page Pressables ignore hitSlop, so each round button is itself the 44pt target.
const BUTTON_SIZE = 44

export type ImageViewerActionsProps = {
  uri: string
  buttonStyle: StyleProp<ViewStyle>
  toastInset: number
}
const VIEWER_SETTLE = { stiffness: 280, damping: 34, mass: 1 } as const

/** Full-screen pinch, drag and double-tap zoom for chat and Markdown images, and Mermaid diagrams. */
export function MobileImageViewer({
  uri,
  label,
  size,
  upscale,
  actions: Actions,
  onPrevious,
  onNext,
  onClose
}: {
  uri: string
  label: string
  /** A drawing's own size; raster images measure themselves. */
  size?: PanZoomSize | null
  /** Let fit enlarge a vector past its natural size. */
  upscale?: boolean
  /** A button beside Close; passed in so diagrams don't pull the share sheet into their bundle. */
  actions?: ComponentType<ImageViewerActionsProps>
  /** In a set of images: steps back or on. Null at that end; both omitted for a lone image. */
  onPrevious?: (() => void) | null
  onNext?: (() => void) | null
  onClose: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useWindowSafeAreaInsets()
  const { width, height } = useWindowDimensions()
  const controlsTop = insets.top + spacing.sm
  // The stage stays full-bleed and fit uses all of it; content is centered and panned clear of the notch, cutouts and control row.
  const contentInsets = useMemo(
    () => ({
      top: controlsTop + BUTTON_SIZE + spacing.sm,
      right: insets.right,
      bottom: insets.bottom,
      left: insets.left
    }),
    [controlsTop, insets.right, insets.bottom, insets.left]
  )
  const { backdropStyle, stageStyle, chromeStyle, close, dismiss } = useViewerPresence(
    onClose,
    width,
    height
  )
  // In the web shell, system Back reaches the shell's claim stack, not this Modal: without a claim it closes the sheet underneath.
  useBackClaim(() => {
    close()
    return true
  })
  return (
    <Modal visible transparent animationType="none" onRequestClose={close}>
      <Animated.View style={styles.root}>
        <Animated.View pointerEvents="none" style={[styles.backdrop, backdropStyle]} />
        <Animated.View style={[styles.stage, stageStyle]}>
          <MobilePanZoomImage
            key={uri}
            uri={uri}
            label={label}
            size={size}
            upscale={upscale}
            insets={contentInsets}
            dismiss={dismiss}
          />
        </Animated.View>
        {onPrevious !== undefined || onNext !== undefined ? (
          <>
            <StepButton
              icon={ChevronLeft}
              label={t('chat.nativeChatImageViewer.previousImage', 'Previous image')}
              onPress={onPrevious ?? null}
              style={{ top: controlsTop, left: insets.left + spacing.lg }}
            />
            <StepButton
              icon={ChevronRight}
              label={t('chat.nativeChatImageViewer.nextImage', 'Next image')}
              onPress={onNext ?? null}
              style={{
                top: controlsTop,
                left: insets.left + spacing.lg + BUTTON_SIZE + spacing.sm
              }}
            />
          </>
        ) : null}
        <Animated.View pointerEvents="box-none" style={[styles.chrome, chromeStyle]}>
          <Pressable
            style={({ pressed }) => [
              styles.close,
              { top: controlsTop, right: insets.right + spacing.lg },
              pressed && { opacity: feedback.pressedOpacity }
            ]}
            onPress={close}
            accessibilityRole="button"
            accessibilityLabel={t('chat.nativeChatImageViewer.closeImage', 'Close image')}
          >
            <X size={22} color={colors.textPrimary} strokeWidth={2} />
          </Pressable>
          {Actions ? (
            <Actions
              uri={uri}
              buttonStyle={[
                styles.close,
                {
                  top: controlsTop,
                  right: insets.right + spacing.lg + BUTTON_SIZE + spacing.sm
                }
              ]}
              toastInset={insets.bottom}
            />
          ) : null}
        </Animated.View>
      </Animated.View>
    </Modal>
  )
}

const NATIVE_DRIVER = Platform.OS !== 'web'

function StepButton({
  icon: Icon,
  label,
  onPress,
  style
}: {
  icon: typeof ChevronLeft
  label: string
  onPress: (() => void) | null
  style: ViewStyle
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      style={({ pressed }) => [
        styles.close,
        style,
        !onPress && { opacity: feedback.disabledOpacity },
        pressed && { opacity: feedback.pressedOpacity }
      ]}
      onPress={onPress ?? undefined}
      disabled={!onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !onPress }}
    >
      <Icon size={22} color={colors.textPrimary} strokeWidth={2} />
    </Pressable>
  )
}

function viewerTiming(value: Animated.Value, toValue: number, ms: number, reducedMotion: boolean) {
  return Animated.timing(value, {
    toValue,
    duration: reducedMotion ? REDUCED_MOTION_FADE_MS : ms,
    easing: VIEWER_EASING,
    useNativeDriver: NATIVE_DRIVER
  })
}

// Grows from the centre while fading in, and shrinks back before the caller unmounts it. A swipe at the fitted size follows the finger in both axes, then leaves or springs back; Reduce Motion fades from where the finger stopped. A close mid-open turns around from where it is.
function useViewerPresence(onClose: () => void, windowWidth: number, windowHeight: number) {
  const reducedMotion = useReduceMotion() === true
  const shown = useRef(new Animated.Value(0)).current
  const dragX = useRef(new Animated.Value(0)).current
  const dragY = useRef(new Animated.Value(0)).current
  const dragSpan = useRef(new Animated.Value(0)).current
  const closing = useRef(false)
  const opening = useRef<Animated.CompositeAnimation | null>(null)
  const dragMotion = useRef<Animated.CompositeAnimation | null>(null)
  const onCloseRef = useRef(onClose)
  const widthRef = useRef(windowWidth)
  const heightRef = useRef(windowHeight)
  const reducedRef = useRef(reducedMotion)
  onCloseRef.current = onClose
  widthRef.current = windowWidth
  heightRef.current = windowHeight
  reducedRef.current = reducedMotion

  useEffect(() => {
    if (closing.current) {
      return
    }
    const fadeIn = viewerTiming(shown, 1, VIEWER_OPEN_MS, reducedMotion)
    opening.current = fadeIn
    fadeIn.start()
    return () => {
      fadeIn.stop()
      if (opening.current === fadeIn) {
        opening.current = null
      }
    }
  }, [reducedMotion, shown])

  const stopDrag = () => {
    dragMotion.current?.stop()
    dragMotion.current = null
  }

  const close = () => {
    if (closing.current) {
      return
    }
    closing.current = true
    opening.current?.stop()
    stopDrag()
    const timing = viewerTiming(shown, 0, VIEWER_CLOSE_MS, reducedRef.current)
    dragMotion.current = timing
    timing.start(({ finished }) => {
      if (finished) {
        onCloseRef.current()
      }
    })
  }

  const placeDrag = (x: number, y: number) => {
    dragX.setValue(x)
    dragY.setValue(y)
    dragSpan.setValue(Math.hypot(x, y))
  }

  const settle = () => {
    stopDrag()
    if (reducedRef.current) {
      placeDrag(0, 0)
      return
    }
    const spring = Animated.parallel([
      Animated.spring(dragX, { toValue: 0, ...VIEWER_SETTLE, useNativeDriver: NATIVE_DRIVER }),
      Animated.spring(dragY, { toValue: 0, ...VIEWER_SETTLE, useNativeDriver: NATIVE_DRIVER }),
      Animated.spring(dragSpan, { toValue: 0, ...VIEWER_SETTLE, useNativeDriver: NATIVE_DRIVER })
    ])
    dragMotion.current = spring
    spring.start()
  }

  const dismiss: MobilePanZoomDismiss = {
    onMove: (translationX, translationY) => {
      if (closing.current) {
        return
      }
      stopDrag()
      placeDrag(translationX, translationY)
    },
    onRelease: (translationX, translationY, velocityX, velocityY) => {
      if (closing.current) {
        return
      }
      if (!shouldDismissImageViewer(translationX, translationY, velocityX, velocityY)) {
        settle()
        return
      }
      closing.current = true
      opening.current?.stop()
      stopDrag()
      if (reducedRef.current) {
        const fade = Animated.timing(shown, {
          toValue: 0,
          duration: REDUCED_MOTION_DISMISS_FADE_MS,
          easing: VIEWER_EASING,
          useNativeDriver: NATIVE_DRIVER
        })
        dragMotion.current = fade
        fade.start(({ finished }) => {
          if (finished) {
            onCloseRef.current()
          }
        })
        return
      }
      const target = imageViewerDismissTarget(
        translationX,
        translationY,
        widthRef.current,
        heightRef.current
      )
      const fly = Animated.parallel([
        Animated.timing(dragX, {
          toValue: target.x,
          duration: IMAGE_VIEWER_DISMISS_MS,
          easing: VIEWER_EASING,
          useNativeDriver: NATIVE_DRIVER
        }),
        Animated.timing(dragY, {
          toValue: target.y,
          duration: IMAGE_VIEWER_DISMISS_MS,
          easing: VIEWER_EASING,
          useNativeDriver: NATIVE_DRIVER
        }),
        Animated.timing(dragSpan, {
          toValue: Math.hypot(target.x, target.y),
          duration: IMAGE_VIEWER_DISMISS_MS,
          easing: VIEWER_EASING,
          useNativeDriver: NATIVE_DRIVER
        })
      ])
      dragMotion.current = fly
      fly.start(({ finished }) => {
        if (finished) {
          onCloseRef.current()
        }
      })
    },
    onCancel: () => {
      if (!closing.current) {
        settle()
      }
    },
    onBack: () => close()
  }

  const dragFade = dragSpan.interpolate({
    inputRange: [0, IMAGE_VIEWER_FADE_DISTANCE],
    outputRange: [1, 0],
    extrapolate: 'clamp'
  })
  const scale = reducedMotion
    ? 1
    : shown.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1] })
  return {
    backdropStyle: { opacity: Animated.multiply(shown, dragFade) },
    stageStyle: {
      opacity: shown,
      transform: [{ translateX: dragX }, { translateY: dragY }, { scale }]
    },
    chromeStyle: { opacity: shown },
    close,
    dismiss
  }
}

const stylesSheet = themedStyleSheet((colors) => ({
  root: {
    flex: 1
  },
  backdrop: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: colors.bgBase
  },
  stage: {
    flex: 1
  },
  chrome: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0
  },
  close: {
    position: 'absolute',
    width: BUTTON_SIZE,
    height: BUTTON_SIZE,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.pill,
    backgroundColor: colors.bgRaised
  }
}))
