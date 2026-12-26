import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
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
export function useMobileDockResize(availableWidth = 0, minWidth = HOST_DOCK_MIN_WIDTH) {
  const dockWidth = useSharedValue(
    clampDockWidthForRow(HOST_DOCK_DEFAULT_WIDTH, availableWidth, minWidth)
  )
  const boundsRef = useRef({ availableWidth, minWidth })
  // Before paint, so a layout change does not draw an unclamped dock first.
  useLayoutEffect(() => {
    boundsRef.current = { availableWidth, minWidth }
    dockWidth.value = clampDockWidthForRow(dockWidth.value, availableWidth, minWidth)
  }, [availableWidth, minWidth, dockWidth])

  useEffect(() => {
    let stale = false
    void loadHostDockWidth().then((saved) => {
      if (!stale) {
        dockWidth.value = clampDockWidthForRow(
          saved,
          boundsRef.current.availableWidth,
          boundsRef.current.minWidth
        )
      }
    })
    return () => {
      stale = true
    }
  }, [dockWidth])

  const resizeGesture = useMemo(() => {
    let dragStart = 0
    return Gesture.Pan()
      .runOnJS(true)
      .minDistance(0)
      .onBegin(() => {
        dragStart = dockWidth.value
      })
      .onUpdate((event) => {
        dockWidth.value = clampDockWidthForRow(
          dragStart - event.translationX,
          boundsRef.current.availableWidth,
          boundsRef.current.minWidth
        )
      })
      .onFinalize(() => {
        const moved = Math.abs(dockWidth.value - dragStart)
        const itemsDocked = boundsRef.current.minWidth > HOST_DOCK_MIN_WIDTH
        // A touch must not save Items' wider minimum over the width chosen for Files.
        if (itemsDocked ? moved >= ITEMS_DOCK_MIN_RESIZE_DRAG : moved > 0) {
          void saveHostDockWidth(dockWidth.value)
        }
      })
  }, [dockWidth])
  // Web has no worklet plugin; mapper hooks need this explicit dependency list.
  const widthStyle = useAnimatedStyle(() => ({ width: dockWidth.value }), [dockWidth])
  return { widthStyle, resizeGesture }
}
