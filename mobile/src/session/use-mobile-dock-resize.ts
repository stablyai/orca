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
  // Clamp the preference, not the shown width, so a narrow layout does not shrink it for good.
  const preferredWidthRef = useRef(HOST_DOCK_DEFAULT_WIDTH)
  const dragRef = useRef<{ start: number; moved: boolean } | null>(null)
  // Before paint, so a layout change does not draw an unclamped dock first.
  useLayoutEffect(() => {
    availableWidthRef.current = availableWidth
    // A layout change mid-drag ends that drag, so the re-clamped width is never saved as the preference.
    dragRef.current = null
    dockWidth.value = clampDockWidthForRow(preferredWidthRef.current, availableWidth)
  }, [availableWidth, dockWidth])

  useEffect(() => {
    let stale = false
    void loadHostDockWidth().then((saved) => {
      if (!stale) {
        preferredWidthRef.current = saved
        dockWidth.value = clampDockWidthForRow(saved, availableWidthRef.current)
      }
    })
    return () => {
      stale = true
    }
  }, [dockWidth])

  const resizeGesture = useMemo(() => {
    return Gesture.Pan()
      .runOnJS(true)
      .minDistance(0)
      .onBegin(() => {
        dragRef.current = { start: dockWidth.value, moved: false }
      })
      .onUpdate((event) => {
        const drag = dragRef.current
        if (!drag) {
          return
        }
        drag.moved ||= event.translationX !== 0
        dockWidth.value = clampDockWidthForRow(
          drag.start - event.translationX,
          availableWidthRef.current
        )
      })
      .onFinalize(() => {
        // Only a drag that changed the width saves it.
        const drag = dragRef.current
        dragRef.current = null
        if (!drag?.moved || dockWidth.value === drag.start) {
          return
        }
        preferredWidthRef.current = dockWidth.value
        void saveHostDockWidth(dockWidth.value)
      })
  }, [dockWidth])
  // Web has no worklet plugin; mapper hooks need this explicit dependency list.
  const widthStyle = useAnimatedStyle(() => ({ width: dockWidth.value }), [dockWidth])
  return { widthStyle, resizeGesture }
}
