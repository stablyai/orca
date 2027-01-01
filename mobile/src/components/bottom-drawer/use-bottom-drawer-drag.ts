import { useLayoutEffect, useMemo, useRef } from 'react'
import { Platform, type LayoutChangeEvent } from 'react-native'
import { Gesture } from 'react-native-gesture-handler'
import {
  ReduceMotion,
  runOnJS,
  useAnimatedScrollHandler,
  useSharedValue,
  withTiming,
  type SharedValue
} from 'react-native-reanimated'
import {
  BOTTOM_DRAWER_HIDE_DURATION_MS,
  BOTTOM_DRAWER_SHOW_DURATION_MS,
  TOP_SCROLL_EPSILON
} from './bottom-drawer-constants'
import {
  REDUCED_MOTION_DISMISS_FADE_MS,
  REDUCED_MOTION_FADE_MS,
  SETTLE_SPRING,
  SHEET_CURVE
} from '../motion/sheet-motion-values'
import { moveDrawerProgress, stopDrawerProgress } from './drawer-progress-motion'
import {
  bottomDrawerDismissMotion,
  bottomDrawerDragProgress,
  bottomDrawerOffset,
  bottomDrawerTravel,
  shouldDismissBottomDrawer
} from './bottom-drawer-drag-motion'

/** The drawer's motion state: `progress` is its position (1 open), `fade` its opacity. */
type DrawerMotion = {
  progress: SharedValue<number>
  fade: SharedValue<number>
  reducedMotion: boolean
}

export type DrawerPosition = Pick<DrawerMotion, 'progress' | 'fade'>

export function useDrawerPosition(): DrawerPosition {
  const progress = useSharedValue(0)
  const fade = useSharedValue(0)
  return useMemo(() => ({ progress, fade }), [progress, fade])
}

/** What opening and closing touch: the position the motion runs on, and the fade it writes whole. */
type DrawerValues = {
  progress: SharedValue<number>
  fade: { value: number }
  reducedMotion: boolean
}

function fadeTo(fade: { value: number }, to: number, duration: number, onDone?: () => void) {
  'worklet'
  // Never: this fade is what replaces the slide under Reduce Motion, so it must not be skipped too.
  fade.value = withTiming(to, { duration, reduceMotion: ReduceMotion.Never }, (finished) => {
    if (finished && onDone) {
      runOnJS(onDone)()
    }
  })
}

/** Opens from wherever the drawer is: a slide, or a fade in place under Reduce Motion. */
export function showDrawer({ progress, fade, reducedMotion }: DrawerValues): void {
  'worklet'
  if (reducedMotion) {
    // A page close still running (Reduce Motion turned on mid-close) would hold the sheet off its place.
    stopDrawerProgress(progress)
    progress.value = 1
    fadeTo(fade, 1, REDUCED_MOTION_FADE_MS)
    return
  }
  fade.value = 1
  moveDrawerProgress(progress, 1, { duration: BOTTOM_DRAWER_SHOW_DURATION_MS, curve: SHEET_CURVE })
}

/** Closes from wherever the drawer is, then reports it gone. */
export function hideDrawer(
  { progress, fade, reducedMotion }: DrawerValues,
  onDone: () => void
): void {
  'worklet'
  if (reducedMotion) {
    // A page open still running would keep the dim up while the sheet fades.
    stopDrawerProgress(progress)
    fadeTo(fade, 0, REDUCED_MOTION_FADE_MS, onDone)
    return
  }
  moveDrawerProgress(
    progress,
    0,
    { duration: BOTTOM_DRAWER_HIDE_DURATION_MS, curve: SHEET_CURVE },
    onDone
  )
}

// A drag reset queued before Back must not release that newer dismissal.
export function useDrawerDismissal(visible: boolean, onChange?: (dismissing: boolean) => void) {
  const latest = useRef(0)
  const revision = useSharedValue(0)
  const wasVisible = useRef(visible)
  useLayoutEffect(() => {
    if (visible === wasVisible.current) {
      return
    }
    wasVisible.current = visible
    if (onChange) {
      revision.value = ++latest.current
      if (visible) {
        onChange(false)
      }
    }
  }, [onChange, revision, visible])
  return useMemo(() => {
    if (!onChange) {
      return
    }
    const notify = (dismissing: boolean, id: number) => {
      if (id === latest.current) {
        onChange(dismissing)
      }
    }
    return {
      begin: () => {
        revision.value = ++latest.current
        onChange(true)
      },
      onDrag: (dismissing: boolean) => {
        'worklet'
        runOnJS(notify)(dismissing, revision.value)
      }
    }
  }, [onChange, revision])
}

/**
 * A drawer's drag along one axis: the finger moves the same progress value that opens and closes
 * it, so a grab mid-open or mid-close takes it where it is, and release carries the finger's speed.
 * `extent` is the drawer's size along the axis and `screenExtent` the screen's.
 */
export function useDrawerDrag(
  args: DrawerMotion & {
    extent: SharedValue<number>
    screenExtent: number
    onDismiss: () => void
    onDragDismissChange?: (dismissing: boolean) => void
    /** Set while the drawer may not close: a pull far enough to close it springs back and calls this. */
    onDismissBlocked?: () => void
  }
) {
  const { progress, fade, extent, screenExtent, reducedMotion, onDismiss, onDragDismissChange } =
    args
  const { onDismissBlocked } = args
  const dragging = useSharedValue(false)
  const dragStartOffset = useSharedValue(0)

  return useMemo(() => {
    const begin = () => {
      'worklet'
      dragging.value = false
    }

    const follow = (translation: number) => {
      'worklet'
      const travel = bottomDrawerTravel(extent.value, screenExtent)
      // Every move: a hide started mid-drag (Back) must yield to the finger, as a plain write does natively.
      stopDrawerProgress(progress)
      if (!dragging.value) {
        // A second drag takes over a slide out. Under Reduce Motion the fade still finishes.
        if (!reducedMotion) {
          onDragDismissChange?.(false)
        }
        dragStartOffset.value = bottomDrawerOffset(progress.value, travel) - translation
        dragging.value = true
      }
      progress.value = bottomDrawerDragProgress(dragStartOffset.value + translation, travel)
    }

    const settle = (velocity: number) => {
      'worklet'
      dragging.value = false
      if (reducedMotion) {
        progress.value = 1
        return
      }
      // Back can start dismissal while a drag is already active.
      onDragDismissChange?.(false)
      const travel = bottomDrawerTravel(extent.value, screenExtent)
      moveDrawerProgress(progress, 1, {
        spring: SETTLE_SPRING,
        velocity: travel > 0 ? -velocity / travel : 0
      })
    }

    const release = (velocity: number) => {
      'worklet'
      if (!dragging.value) {
        return
      }
      dragging.value = false
      const travel = bottomDrawerTravel(extent.value, screenExtent)
      const offset = bottomDrawerOffset(progress.value, travel)
      if (!shouldDismissBottomDrawer(offset, velocity, extent.value)) {
        settle(velocity)
        return
      }
      if (onDismissBlocked) {
        settle(velocity)
        runOnJS(onDismissBlocked)()
        return
      }
      onDragDismissChange?.(true)
      if (reducedMotion) {
        fadeTo(fade, 0, REDUCED_MOTION_DISMISS_FADE_MS, onDismiss)
        return
      }
      const motion = bottomDrawerDismissMotion(
        offset,
        velocity,
        travel,
        BOTTOM_DRAWER_HIDE_DURATION_MS
      )
      moveDrawerProgress(
        progress,
        0,
        { duration: motion.duration, curve: [motion.x1, motion.y1, 0.2, 1] },
        onDismiss
      )
    }

    return { begin, follow, settle, release, dragging }
  }, [
    progress,
    fade,
    extent,
    screenExtent,
    reducedMotion,
    onDismiss,
    onDragDismissChange,
    onDismissBlocked,
    dragging,
    dragStartOffset
  ])
}

/** The bottom sheet's grabber and content drags, over its scrollable content. */
export function useBottomDrawerDrag(
  args: DrawerMotion & {
    sheetHeight: SharedValue<number>
    screenHeight: number
    scrollOffsetY: SharedValue<number>
    onDismiss: () => void
    onDragDismissChange?: (dismissing: boolean) => void
    /** False leaves the sheet in place under every drag, e.g. while it is busy. */
    dismissible?: boolean
    onDismissBlocked?: () => void
    /** False while a page scrolls its own list: only the grabber drags the sheet then. */
    contentDrags: boolean
  }
) {
  const { scrollOffsetY, contentDrags } = args
  const enabled = args.dismissible !== false || args.onDismissBlocked !== undefined
  const drag = useDrawerDrag({
    ...args,
    extent: args.sheetHeight,
    screenExtent: args.screenHeight
  })

  // A native gesture can still call its previous handler as the committed hide starts.
  const dismissible = useSharedValue(enabled)
  const { dragging } = drag
  const leftToContent = useSharedValue(false)
  useLayoutEffect(() => {
    dismissible.value = enabled
    if (!enabled) {
      dragging.value = false
    }
  }, [enabled, dismissible, dragging])

  const scrollHandler = useAnimatedScrollHandler((event) => {
    scrollOffsetY.value = Math.max(event.contentOffset.y, 0)
  })

  /** How far the content scrolls in all. */
  const scrollRange = useSharedValue(0)
  const scrollMeasure = useMemo(() => {
    let [content, viewport] = [0, 0]
    return {
      onLayout: ({ nativeEvent }: LayoutChangeEvent) => {
        viewport = nativeEvent.layout.height
        scrollRange.value = content - viewport
      },
      onContentSizeChange: (_width: number, height: number) => {
        content = height
        scrollRange.value = content - viewport
      }
    }
  }, [scrollRange])

  const scrollGesture = useMemo(() => Gesture.Native(), [])
  const handlePanGesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetY([-8, 8])
        .simultaneousWithExternalGesture(scrollGesture)
        .onBegin(() => {
          if (dismissible.value) {
            drag.begin()
          }
        })
        .onUpdate((e) => {
          if (dismissible.value) {
            drag.follow(e.translationY)
          }
        })
        .onEnd((e) => {
          if (dismissible.value) {
            drag.release(e.velocityY)
          }
        }),
    [dismissible, drag, scrollGesture]
  )
  const contentPanGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(contentDrags)
        .activeOffsetY([-8, 8])
        .simultaneousWithExternalGesture(scrollGesture)
        .onBegin(() => {
          // A browser goes on scrolling a touch past the top, so there it never turns into the sheet's.
          leftToContent.value = Platform.OS === 'web' && scrollOffsetY.value > TOP_SCROLL_EPSILON
          if (dismissible.value) {
            drag.begin()
          }
        })
        .onUpdate((e) => {
          if (!dismissible.value || leftToContent.value) {
            return
          }
          // The content scrolls up from its top; moving the sheet under it would end that scroll in WebKit.
          if (
            !drag.dragging.value &&
            e.translationY <= 0 &&
            scrollRange.value > TOP_SCROLL_EPSILON
          ) {
            return
          }
          // Tall content scrolls back to its top before a downward drag takes the sheet.
          if (scrollOffsetY.value > TOP_SCROLL_EPSILON) {
            if (drag.dragging.value) {
              drag.settle(0)
            }
            return
          }
          drag.follow(e.translationY)
        })
        .onEnd((e) => {
          if (dismissible.value) {
            drag.release(e.velocityY)
          }
        }),
    [contentDrags, dismissible, drag, leftToContent, scrollGesture, scrollOffsetY, scrollRange]
  )

  return { scrollHandler, scrollGesture, scrollMeasure, handlePanGesture, contentPanGesture }
}
