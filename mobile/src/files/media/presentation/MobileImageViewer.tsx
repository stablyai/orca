import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react'
import {
  ActivityIndicator,
  Animated,
  Easing,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { ChevronLeft, ChevronRight, X } from 'lucide-react-native'
import { useWindowSafeAreaInsets } from '../../../layout/side-safe-area'
import { feedback, radii, spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { PanZoomSize } from '../../../../../src/shared/document-preview/pan-zoom-view'
import { MobilePanZoomImage } from './MobilePanZoomImage'
import { REDUCED_MOTION_FADE_MS, SHEET_CURVE } from '../../../components/motion/sheet-motion-values'
import { useReducedMotionEnabled } from '../../../platform/accessibility/use-reduced-motion'
import { useBackClaim } from '../../../navigation/use-back-claim'
import { IMAGE_DISMISS_DISTANCE } from './mobile-image-viewer-swipe'
import type { MobilePanZoomViewerGestures } from './use-mobile-pan-zoom'

const VIEWER_EASING = Easing.bezier(...SHEET_CURVE)
const VIEWER_OPEN_MS = 250
const VIEWER_CLOSE_MS = 200
const SWIPE_RETURN_SPRING = { toValue: 0, stiffness: 420, damping: 32, mass: 1 }
const SWIPE_EDGE_RESISTANCE = 0.25
const SWIPE_TRAVEL = { inputRange: [0, IMAGE_DISMISS_DISTANCE * 2], extrapolate: 'clamp' as const }
// Page Pressables ignore hitSlop, so each round button is itself the 44pt target.
const BUTTON_SIZE = 44

export type ImageViewerActionsProps = {
  uri: string
  buttonStyle: StyleProp<ViewStyle>
  toastInset: number
}

/** Full-screen pinch, drag and double-tap zoom for chat and Markdown images, and Mermaid diagrams. */
export function MobileImageViewer({
  uri,
  label,
  imageIndex,
  unavailable = false,
  size,
  upscale,
  actions: Actions,
  onPrevious,
  onNext,
  onClose
}: {
  uri: string | null
  label: string
  /** Gallery slot, stable while its image is loading. Enables viewer swipes. */
  imageIndex?: number
  unavailable?: boolean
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
  const { style, stageStyle, close, isClosing, reducedMotion } = useViewerPresence(onClose)
  const hasSteps = onPrevious !== undefined || onNext !== undefined
  const swipe = useViewerSwipe({ onPrevious, onNext, close, isClosing, reducedMotion, hasSteps })
  const canSwipe = imageIndex !== undefined
  const [failed, setFailed] = useState<{ uri: string; index: number } | null>(null)
  const failedToRender = failed?.uri === uri && failed.index === imageIndex
  const imageUri = failedToRender ? null : uri
  // In the web shell, system Back reaches the shell's claim stack, not this Modal: without a claim it closes the sheet underneath.
  useBackClaim(() => {
    close()
    return true
  })
  return (
    <Modal visible transparent animationType="none" onRequestClose={close}>
      <Animated.View style={[styles.stage, style]}>
        <Animated.View pointerEvents="none" style={[styles.backdrop, swipe.backdropStyle]} />
        <Animated.View style={[styles.stage, stageStyle]}>
          <MobilePanZoomImage
            key={imageIndex ?? uri}
            uri={imageUri}
            label={label}
            size={size}
            upscale={upscale}
            onError={uri && canSwipe ? () => setFailed({ uri, index: imageIndex }) : undefined}
            viewerGestures={canSwipe ? swipe.gestures : undefined}
            imageStyle={canSwipe ? swipe.imageStyle : undefined}
          />
          {imageUri === null ? (
            <View pointerEvents="none" style={styles.status} accessibilityLiveRegion="polite">
              {unavailable || failedToRender ? (
                <Text style={styles.statusText}>
                  {t('files.fileMediaPreview.loadFailed', 'Unable to load media')}
                </Text>
              ) : (
                <ActivityIndicator
                  color={colors.textMuted}
                  accessibilityLabel={t('files.fileMediaPreview.loading', 'Loading media...')}
                />
              )}
            </View>
          ) : null}
        </Animated.View>
        {hasSteps ? (
          <>
            <StepButton
              icon={ChevronLeft}
              label={t('chat.nativeChatImageViewer.previousImage', 'Previous image')}
              onPress={onPrevious ? swipe.previous : null}
              style={{ top: insets.top + spacing.sm, left: insets.left + spacing.lg }}
            />
            <StepButton
              icon={ChevronRight}
              label={t('chat.nativeChatImageViewer.nextImage', 'Next image')}
              onPress={onNext ? swipe.next : null}
              style={{
                top: insets.top + spacing.sm,
                left: insets.left + spacing.lg + BUTTON_SIZE + spacing.sm
              }}
            />
          </>
        ) : null}
        <Pressable
          style={({ pressed }) => [
            styles.close,
            { top: insets.top + spacing.sm, right: insets.right + spacing.lg },
            pressed && { opacity: feedback.pressedOpacity }
          ]}
          onPress={close}
          accessibilityRole="button"
          accessibilityLabel={t('chat.nativeChatImageViewer.closeImage', 'Close image')}
        >
          <X size={22} color={colors.textPrimary} strokeWidth={2} />
        </Pressable>
        {Actions && imageUri !== null ? (
          <Actions
            key={imageIndex}
            uri={imageUri}
            buttonStyle={[
              styles.close,
              {
                top: insets.top + spacing.sm,
                right: insets.right + spacing.lg + BUTTON_SIZE + spacing.sm
              }
            ]}
            toastInset={insets.bottom}
          />
        ) : null}
      </Animated.View>
    </Modal>
  )
}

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
    useNativeDriver: Platform.OS !== 'web'
  })
}

// Grows from the centre while fading in, and shrinks back before the caller unmounts it; a close mid-open turns around from where it is.
function useViewerPresence(onClose: () => void) {
  const reducedMotion = useReducedMotionEnabled() === true
  const [shown] = useState(() => new Animated.Value(0))
  const closing = useRef(false)
  useEffect(() => {
    if (!closing.current) {
      viewerTiming(shown, 1, VIEWER_OPEN_MS, reducedMotion).start()
    }
  }, [reducedMotion, shown])
  useLayoutEffect(() => () => shown.stopAnimation(), [shown])
  const isClosing = () => closing.current
  const close = () => {
    if (closing.current) {
      return
    }
    closing.current = true
    viewerTiming(shown, 0, VIEWER_CLOSE_MS, reducedMotion).start(({ finished }) => {
      if (finished) {
        onClose()
      }
    })
  }
  const scale = reducedMotion
    ? 1
    : shown.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1] })
  return {
    style: { opacity: shown },
    stageStyle: { transform: [{ scale }] },
    close,
    isClosing,
    reducedMotion
  }
}

function useViewerSwipe({
  onPrevious,
  onNext,
  close,
  isClosing,
  reducedMotion,
  hasSteps
}: {
  onPrevious?: (() => void) | null
  onNext?: (() => void) | null
  close: () => void
  isClosing: () => boolean
  reducedMotion: boolean
  hasSteps: boolean
}) {
  const [x] = useState(() => new Animated.Value(0))
  const [y] = useState(() => new Animated.Value(0))
  const reset = () => {
    if (!isClosing()) {
      x.setValue(0)
      y.setValue(0)
    }
  }
  const step = (onStep: () => void) => {
    if (!isClosing()) {
      reset()
      onStep()
    }
  }
  const gestures: MobilePanZoomViewerGestures = {
    reset,
    move: (axis, distance) => {
      if (isClosing()) {
        return
      }
      if (axis === 'y') {
        y.setValue(Math.max(0, distance))
      } else if (hasSteps) {
        const available = distance > 0 ? onPrevious : onNext
        x.setValue(available ? distance : distance * SWIPE_EDGE_RESISTANCE)
      }
    },
    finish: (action) => {
      if (isClosing()) {
        return
      }
      if (action === 'dismiss') {
        close()
        return
      }
      const onStep = action === 'previous' ? onPrevious : action === 'next' ? onNext : null
      if (onStep) {
        step(onStep)
      } else if (reducedMotion) {
        reset()
      } else {
        const spring = { ...SWIPE_RETURN_SPRING, useNativeDriver: Platform.OS !== 'web' }
        Animated.parallel([Animated.spring(x, spring), Animated.spring(y, spring)]).start()
      }
    }
  }
  const opacity = y.interpolate({ ...SWIPE_TRAVEL, outputRange: [1, 0.2] })
  const scale = reducedMotion ? 1 : y.interpolate({ ...SWIPE_TRAVEL, outputRange: [1, 0.9] })
  return {
    gestures,
    previous: () => onPrevious && step(onPrevious),
    next: () => onNext && step(onNext),
    backdropStyle: { opacity },
    imageStyle: { transform: [{ translateX: x }, { translateY: y }, { scale }] }
  }
}

const stylesSheet = themedStyleSheet((colors) => ({
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.bgBase
  },
  stage: {
    flex: 1
  },
  status: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  statusText: {
    color: colors.textMuted,
    fontSize: typography.bodySize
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
