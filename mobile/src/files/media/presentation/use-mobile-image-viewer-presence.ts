import { useEffect, useRef } from 'react'
import { Animated, Easing, Platform } from 'react-native'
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
import type { MobilePanZoomDismiss } from '../../../components/image-viewer-swipe'

const VIEWER_EASING = Easing.bezier(...SHEET_CURVE)
const VIEWER_OPEN_MS = 250
const VIEWER_CLOSE_MS = 200
const VIEWER_SETTLE = { stiffness: 280, damping: 34, mass: 1 } as const
const NATIVE_DRIVER = Platform.OS !== 'web'

function viewerTiming(value: Animated.Value, toValue: number, ms: number, reducedMotion: boolean) {
  return Animated.timing(value, {
    toValue,
    duration: reducedMotion ? REDUCED_MOTION_FADE_MS : ms,
    easing: VIEWER_EASING,
    useNativeDriver: NATIVE_DRIVER
  })
}

// Grows from the centre while fading in, and shrinks back before the caller unmounts it. A swipe at the fitted size follows the finger in both axes, then leaves or springs back; Reduce Motion fades from where the finger stopped. A close mid-open turns around from where it is.
export function useViewerPresence(onClose: () => void, windowWidth: number, windowHeight: number) {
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
