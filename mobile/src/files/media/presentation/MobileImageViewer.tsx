import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react'
import {
  ActivityIndicator,
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { ChevronLeft, ChevronRight, ImageOff, X } from 'lucide-react-native'
import { useWindowSafeAreaInsets } from '../../../layout/side-safe-area'
import { feedback, radii, spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { PanZoomSize } from '../../../../../src/shared/document-preview/pan-zoom-view'
import { MobilePanZoomImage } from './MobilePanZoomImage'
import { useViewerStep } from './use-viewer-step'
import { REDUCED_MOTION_FADE_MS, SHEET_CURVE } from '../../../components/motion/sheet-motion-values'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'
import { RouteModal } from '../../../navigation/route-modal'
import { useBackClaim } from '../../../navigation/use-back-claim'

const VIEWER_EASING = Easing.bezier(...SHEET_CURVE)
const VIEWER_OPEN_MS = 250
const VIEWER_CLOSE_MS = 200
// Page Pressables ignore hitSlop, so each round button is itself the 44pt target.
const BUTTON_SIZE = 44
// A cached image loads within a frame or two; only a real wait shows the spinner.
const LOADING_DELAY_MS = 250

// DOM elements, as the canvas inside is: two images side by side while a step slides them.
const PANE_STYLE = { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 } as const
const LEAVING_PANE_STYLE = { ...PANE_STYLE, pointerEvents: 'none' } as const

export type ImageViewerActionsProps = {
  uri: string
  buttonStyle: StyleProp<ViewStyle>
  toastInset: number
}

/** Full-screen pan and zoom for images and diagrams, with swipe navigation for galleries. */
export function MobileImageViewer({
  uri,
  label,
  failed = false,
  occurrence,
  size,
  upscale,
  actions: Actions,
  onPrevious,
  onNext,
  onLoad,
  onError,
  onClose
}: {
  /** Null while the image is still being fetched: the viewer waits, and a set can still be stepped. */
  uri: string | null
  label: string
  /** The image will not arrive; one that fails to decode is noticed here. */
  failed?: boolean
  /** Which image of a set this is: its source can still be on its way, or be shared with another. */
  occurrence?: object | number
  /** A drawing's own size; raster images measure themselves. */
  size?: PanZoomSize | null
  /** Let fit enlarge a vector past its natural size. */
  upscale?: boolean
  /** A button beside Close; passed in so diagrams don't pull the share sheet into their bundle. */
  actions?: ComponentType<ImageViewerActionsProps>
  /** In a set of images: steps back or on. Null at that end; both omitted for a lone image. */
  onPrevious?: (() => void) | null
  onNext?: (() => void) | null
  /** The image at `uri` loaded, or could not be decoded. */
  onLoad?: () => void
  onError?: () => void
  onClose: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useWindowSafeAreaInsets()
  const controlsTop = insets.top + spacing.sm
  const stepping = onPrevious !== undefined || onNext !== undefined
  const contentInsets = useMemo(
    () => ({
      top: controlsTop + BUTTON_SIZE + spacing.sm,
      topCornerWidth: stepping ? spacing.lg + 2 * (BUTTON_SIZE + spacing.sm) : 0,
      right: insets.right,
      bottom: insets.bottom,
      left: insets.left
    }),
    [controlsTop, stepping, insets.right, insets.bottom, insets.left]
  )
  const { style, stageStyle, close } = useViewerPresence(onClose)
  const [settled, setSettled] = useState<{ uri: string; loaded: boolean } | null>(null)
  // Keep pointer capture through a host read, but reset pan and zoom when stepping to another image.
  const selection = occurrence ?? uri
  const [attempt, setAttempt] = useState({ of: selection, count: 0 })
  if (attempt.of !== selection) {
    setAttempt({ of: selection, count: attempt.count + 1 })
    setSettled(null)
  }
  const loaded = uri !== null && settled?.uri === uri ? settled.loaded : null
  const state = failed || loaded === false ? 'failed' : loaded ? 'loaded' : 'loading'
  const shownUri = state === 'failed' ? null : uri
  const picture = { uri: shownUri, label, size, upscale }
  const { leaving, image, leavingImage, step, takeArrival } = useViewerStep(attempt.count, picture)
  const stepPrevious = onPrevious ? step('previous', onPrevious) : null
  const stepNext = onNext ? step('next', onNext) : null
  // In the web shell, system Back reaches the shell's claim stack, not this Modal: without a claim it closes the sheet underneath.
  useBackClaim(() => {
    close()
    return true
  })
  return (
    <RouteModal visible transparent animationType="none" onRequestClose={close}>
      <Animated.View style={[styles.backdrop, style]}>
        <Animated.View style={[styles.stage, stageStyle]}>
          {leaving ? (
            <div key={leaving.of} style={LEAVING_PANE_STYLE} aria-hidden>
              <MobilePanZoomImage
                {...leaving.picture}
                insets={contentInsets}
                active={false}
                slideRef={leavingImage}
              />
            </div>
          ) : null}
          <div key={attempt.count} style={PANE_STYLE}>
            <MobilePanZoomImage
              {...picture}
              slideRef={image}
              insets={contentInsets}
              swipe={stepping ? { onPrevious: stepPrevious, onNext: stepNext, takeArrival } : null}
              onLoad={() => {
                if (shownUri) {
                  setSettled({ uri: shownUri, loaded: true })
                  onLoad?.()
                }
              }}
              onError={() => {
                if (shownUri) {
                  setSettled({ uri: shownUri, loaded: false })
                  onError?.()
                }
              }}
            />
            {state === 'loading' ? (
              <ViewerLoading />
            ) : state === 'failed' ? (
              <View style={styles.status} pointerEvents="none">
                <ImageOff size={28} color={colors.textSecondary} strokeWidth={1.75} />
                <Text style={styles.statusText}>
                  {t('chat.nativeChatImageViewer.imageLoadFailed', "Couldn't load image")}
                </Text>
              </View>
            ) : null}
          </div>
        </Animated.View>
        {stepping ? (
          <>
            <StepButton
              icon={ChevronLeft}
              label={t('chat.nativeChatImageViewer.previousImage', 'Previous image')}
              onPress={stepPrevious && (() => stepPrevious())}
              style={{ top: controlsTop, left: insets.left + spacing.lg }}
            />
            <StepButton
              icon={ChevronRight}
              label={t('chat.nativeChatImageViewer.nextImage', 'Next image')}
              onPress={stepNext && (() => stepNext())}
              style={{
                top: controlsTop,
                left: insets.left + spacing.lg + BUTTON_SIZE + spacing.sm
              }}
            />
          </>
        ) : null}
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
        {Actions && uri && state === 'loaded' ? (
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
    </RouteModal>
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

function ViewerLoading(): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const reducedMotion = useReduceMotion()
  const label = t('chat.nativeChatImageViewer.imageLoading', 'Loading image')
  const shown = useRef(new Animated.Value(0)).current
  useEffect(() => {
    const appearing = Animated.timing(shown, {
      toValue: 1,
      duration: REDUCED_MOTION_FADE_MS,
      delay: LOADING_DELAY_MS,
      useNativeDriver: Platform.OS !== 'web'
    })
    appearing.start()
    return () => appearing.stop()
  }, [shown])
  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.status, { opacity: shown }]}
      accessibilityRole="progressbar"
      accessibilityLabel={label}
    >
      {reducedMotion ? (
        <Text style={styles.statusText}>{label}</Text>
      ) : (
        <ActivityIndicator size="small" color={colors.textMuted} />
      )}
    </Animated.View>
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
  const reducedMotion = useReduceMotion()
  const shown = useRef(new Animated.Value(0)).current
  const closing = useRef(false)
  useEffect(() => {
    if (closing.current) {
      return
    }
    const opening = viewerTiming(shown, 1, VIEWER_OPEN_MS, reducedMotion)
    opening.start()
    return () => opening.stop()
  }, [reducedMotion, shown])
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
  return { style: { opacity: shown }, stageStyle: { transform: [{ scale }] }, close }
}

const stylesSheet = themedStyleSheet((colors) => ({
  backdrop: {
    flex: 1,
    backgroundColor: colors.bgBase
  },
  stage: {
    flex: 1,
    overflow: 'hidden'
  },
  // Over the canvas but not in its way: the swipe and pinch surface is underneath.
  status: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm
  },
  statusText: {
    fontSize: typography.bodySize,
    color: colors.textSecondary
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
