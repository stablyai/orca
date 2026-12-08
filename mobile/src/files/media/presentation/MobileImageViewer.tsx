import { useEffect, useMemo, useRef, type ComponentType } from 'react'
import {
  Animated,
  Easing,
  Modal,
  Platform,
  StyleSheet,
  type StyleProp,
  type ViewStyle
} from 'react-native'
import { ChevronLeft, ChevronRight, X } from 'lucide-react-native'
import { useWindowSafeAreaInsets } from '../../../layout/side-safe-area'
import { View } from '../../../ui/primitives'
import { IconButton } from '../../../ui/components/IconButton'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { PanZoomSize } from '../../../../../src/shared/document-preview/pan-zoom-view'
import { MobilePanZoomImage } from './MobilePanZoomImage'
import { REDUCED_MOTION_FADE_MS, SHEET_CURVE } from '../../../components/motion/sheet-motion-values'
import { useReducedMotionEnabled } from '../../../platform/accessibility/use-reduced-motion'
import { useBackClaim } from '../../../navigation/use-back-claim'

const VIEWER_EASING = Easing.bezier(...SHEET_CURVE)
const VIEWER_OPEN_MS = 250
const VIEWER_CLOSE_MS = 200
// Page Pressables ignore hitSlop, so each round button is itself the 44pt target.
const BUTTON_SIZE = 44
const GAP = 8
const MARGIN = 16

export type ImageViewerActionsProps = {
  uri: string
  buttonStyle: StyleProp<ViewStyle>
  toastInset: number
}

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
  const colors = useUiColors()
  const t = useMobileTranslation()
  const insets = useWindowSafeAreaInsets()
  const controlsTop = insets.top + GAP
  // The stage stays full-bleed and fit uses all of it; content is centered and panned clear of the notch, cutouts and control row.
  const contentInsets = useMemo(
    () => ({
      top: controlsTop + BUTTON_SIZE + GAP,
      right: insets.right,
      bottom: insets.bottom,
      left: insets.left
    }),
    [controlsTop, insets.right, insets.bottom, insets.left]
  )
  const { style, stageStyle, close } = useViewerPresence(onClose)
  // In the web shell, system Back reaches the shell's claim stack, not this Modal: without a claim it closes the sheet underneath.
  useBackClaim(() => {
    close()
    return true
  })
  return (
    <Modal visible transparent animationType="none" onRequestClose={close}>
      <Animated.View style={[StyleSheet.absoluteFill, style]}>
        <View className="flex-1 bg-background">
          <Animated.View style={[StyleSheet.absoluteFill, stageStyle]}>
            <MobilePanZoomImage
              key={uri}
              uri={uri}
              label={label}
              size={size}
              upscale={upscale}
              insets={contentInsets}
            />
          </Animated.View>
          {onPrevious !== undefined || onNext !== undefined ? (
            <>
              <View className="absolute" style={{ top: controlsTop, left: insets.left + MARGIN }}>
                <IconButton
                  variant="tonal"
                  icon={ChevronLeft}
                  accessibilityLabel={t(
                    'chat.nativeChatImageViewer.previousImage',
                    'Previous image'
                  )}
                  onPress={onPrevious ?? undefined}
                  disabled={!onPrevious}
                />
              </View>
              <View
                className="absolute"
                style={{ top: controlsTop, left: insets.left + MARGIN + BUTTON_SIZE + GAP }}
              >
                <IconButton
                  variant="tonal"
                  icon={ChevronRight}
                  accessibilityLabel={t('chat.nativeChatImageViewer.nextImage', 'Next image')}
                  onPress={onNext ?? undefined}
                  disabled={!onNext}
                />
              </View>
            </>
          ) : null}
          <View className="absolute" style={{ top: controlsTop, right: insets.right + MARGIN }}>
            <IconButton
              variant="tonal"
              icon={X}
              accessibilityLabel={t('chat.nativeChatImageViewer.closeImage', 'Close image')}
              onPress={close}
            />
          </View>
          {Actions ? (
            <Actions
              uri={uri}
              // The caller's own button, drawn as a tonal IconButton beside Close.
              buttonStyle={{
                position: 'absolute',
                top: controlsTop,
                right: insets.right + MARGIN + BUTTON_SIZE + GAP,
                width: BUTTON_SIZE,
                height: BUTTON_SIZE,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: BUTTON_SIZE / 2,
                backgroundColor: colors.fill
              }}
              toastInset={insets.bottom}
            />
          ) : null}
        </View>
      </Animated.View>
    </Modal>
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
