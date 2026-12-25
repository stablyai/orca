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

function clampDockWidthForRow(width: number, availableWidth: number): number {
  const maxForRow =
    Number.isFinite(availableWidth) && availableWidth > 0
      ? Math.max(HOST_DOCK_MIN_WIDTH, availableWidth - SESSION_DOCK_MIN_MAIN_WIDTH)
      : HOST_DOCK_MAX_WIDTH
  return Math.min(Math.min(HOST_DOCK_MAX_WIDTH, maxForRow), clampHostDockWidth(width))
}

// Attach the drag to a leaf edge overlay: Android child scroll views consume container move events.
// Dragging left widens the right dock. The width is a shared value, so a drag never re-renders the panel.
export function useMobileDockResize(availableWidth = 0) {
  const dockWidth = useSharedValue(clampDockWidthForRow(HOST_DOCK_DEFAULT_WIDTH, availableWidth))
  const availableWidthRef = useRef(availableWidth)
  // Before paint, so a layout change does not draw an unclamped dock first.
  useLayoutEffect(() => {
    availableWidthRef.current = availableWidth
    dockWidth.value = clampDockWidthForRow(dockWidth.value, availableWidth)
  }, [availableWidth, dockWidth])

  useEffect(() => {
    let stale = false
    void loadHostDockWidth().then((saved) => {
      if (!stale) {
        dockWidth.value = clampDockWidthForRow(saved, availableWidthRef.current)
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
          availableWidthRef.current
        )
      })
      .onFinalize(() => {
        void saveHostDockWidth(dockWidth.value)
      })
  }, [dockWidth])
  // Web has no worklet plugin; mapper hooks need this explicit dependency list.
  const widthStyle = useAnimatedStyle(() => ({ width: dockWidth.value }), [dockWidth])
  return { widthStyle, resizeGesture }
}
