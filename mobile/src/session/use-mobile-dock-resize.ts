import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { Gesture } from 'react-native-gesture-handler'
import { useAnimatedStyle, useSharedValue } from 'react-native-reanimated'
import {
  HOST_DOCK_DEFAULT_WIDTH,
  HOST_DOCK_MAX_WIDTH,
  HOST_DOCK_MIN_WIDTH,
  clampHostDockWidth,
  loadHostDockWidth,
  saveHostDockWidth
} from '../storage/preferences'
import { SESSION_DOCK_MIN_MAIN_WIDTH } from './session-panel-host'

// A shorter drag on Items is a touch.
const ITEMS_DOCK_MIN_RESIZE_DRAG = 8

function clampDockWidthForRow(width: number, availableWidth: number, minWidth: number): number {
  const maxForRow =
    Number.isFinite(availableWidth) && availableWidth > 0
      ? Math.max(HOST_DOCK_MIN_WIDTH, availableWidth - SESSION_DOCK_MIN_MAIN_WIDTH)
      : HOST_DOCK_MAX_WIDTH
  return Math.min(HOST_DOCK_MAX_WIDTH, maxForRow, Math.max(minWidth, clampHostDockWidth(width)))
}

// Attach the drag to a leaf edge overlay: Android child scroll views consume container move events.
// Dragging left widens the right dock. The width is a shared value, so a drag never re-renders the panel.
export function useMobileDockResize(
  availableWidth = 0,
  minWidth = HOST_DOCK_MIN_WIDTH,
  /** Set by the hinge of a half-folded phone, over the chosen width, which is kept for later. */
  fixedWidth?: number
) {
  const dockWidth = useSharedValue(
    clampDockWidthForRow(HOST_DOCK_DEFAULT_WIDTH, availableWidth, minWidth)
  )
  const boundsRef = useRef({ availableWidth, minWidth })
  const preferredWidthRef = useRef<number | null>(null)
  const dragStartRef = useRef<number | null>(null)
  const showWidth = useCallback(
    (width = preferredWidthRef.current ?? HOST_DOCK_DEFAULT_WIDTH) => {
      const { availableWidth, minWidth } = boundsRef.current
      dockWidth.value = clampDockWidthForRow(width, availableWidth, minWidth)
    },
    [dockWidth]
  )

  // A layout change cancels any drag so a temporary clamp cannot become the preference.
  useLayoutEffect(() => {
    boundsRef.current = { availableWidth, minWidth }
    dragStartRef.current = null
    showWidth()
  }, [availableWidth, minWidth, showWidth])

  useEffect(() => {
    let stale = false
    void loadHostDockWidth().then((saved) => {
      if (!stale && preferredWidthRef.current === null) {
        preferredWidthRef.current = saved
        if (dragStartRef.current === null) {
          showWidth()
        }
      }
    })
    return () => {
      stale = true
    }
  }, [showWidth])

  const fixed = fixedWidth !== undefined
  const resizeGesture = useMemo(() => {
    return Gesture.Pan()
      .enabled(!fixed)
      .runOnJS(true)
      .minDistance(0)
      .onBegin(() => {
        dragStartRef.current = dockWidth.value
      })
      .onUpdate((event) => {
        if (dragStartRef.current !== null) {
          showWidth(dragStartRef.current - event.translationX)
        }
      })
      .onFinalize(() => {
        const start = dragStartRef.current
        dragStartRef.current = null
        if (start === null) {
          return
        }
        const width = dockWidth.value
        const moved = Math.abs(width - start)
        const itemsDocked = boundsRef.current.minWidth > HOST_DOCK_MIN_WIDTH
        // A touch must not save Items' wider minimum over the width chosen for Files.
        if (itemsDocked ? moved >= ITEMS_DOCK_MIN_RESIZE_DRAG : moved > 0) {
          preferredWidthRef.current = width
          void saveHostDockWidth(width)
        } else {
          showWidth()
        }
      })
  }, [dockWidth, fixed, showWidth])
  // Web has no worklet plugin; mapper hooks need this explicit dependency list.
  const widthStyle = useAnimatedStyle(
    () => ({ width: fixedWidth ?? dockWidth.value }),
    [dockWidth, fixedWidth]
  )
  return { widthStyle, resizeGesture }
}
