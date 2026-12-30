import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { LayoutChangeEvent } from 'react-native'
import { Gesture } from 'react-native-gesture-handler'
import {
  ReduceMotion,
  cancelAnimation,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring
} from 'react-native-reanimated'
import { projectedRelease } from '../../components/motion/gesture-release-motion'
import { SETTLE_SPRING } from '../../components/motion/sheet-motion-values'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { triggerSelection } from '../../platform/haptics/haptics'
import { mobileSessionSwipeStops, type MobileSessionTabSummary } from './mobile-session-tab-rows'
import type { MobileSessionTab } from './mobile-session-tabs'
import type { SwitchSessionTabOptions } from './use-mobile-session-tab-switching'
import type { SessionPageMotion } from '../motion/use-session-page-motion'

const FLICK_VELOCITY = 600
// With no other tab, the page gives only this share of the drag.
const EDGE_RESISTANCE = 0.25
const SIDE_OPACITY = 0.4
const DRAG_SLOP = 10
// On the web, releasing a drag also clicks what it ended over.
const DRAG_CLICK_WINDOW_MS = 400

/**
 * Swiping the top bar steps through the tabs. The page follows the finger with its neighbours a width
 * aside, and the title goes the same share of its own, shorter way.
 */
export function useMobileSessionTabSwipe(
  motion: SessionPageMotion,
  tabs: readonly MobileSessionTabSummary[],
  activeTabId: string | null,
  switchSessionTab: (tab: MobileSessionTab, options?: SwitchSessionTabOptions) => void
) {
  const reducedMotion = useReduceMotion()
  const { offset, width: pageWidth, arriving: arrivingRef, setPeek } = motion
  const width = useSharedValue(0)
  const dragStart = useSharedValue(0)
  const [lastPane] = useState(() => new Map<string, string>())
  const [dragging, setDragging] = useState(false)
  const { previous, next } = useMemo(
    () => mobileSessionSwipeStops(tabs, activeTabId, lastPane),
    [tabs, activeTabId, lastPane]
  )
  const dragEndedAtRef = useRef(0)
  const stopsRef = useRef({ previous, next, reducedMotion, switchSessionTab })
  useLayoutEffect(() => {
    stopsRef.current = { previous, next, reducedMotion, switchSessionTab }
  }, [previous, next, reducedMotion, switchSessionTab])
  // Shows the tab on the side the page has moved off.
  const uncover = () => {
    const { previous: before, next: after } = stopsRef.current
    const row = offset.value > 0 ? before : after
    setPeek(row && offset.value !== 0 ? { place: offset.value > 0 ? -1 : 1, row } : null)
  }
  const settle = (velocity: number) => {
    const rest = () => setPeek(null)
    if (stopsRef.current.reducedMotion || offset.value === 0) {
      offset.value = 0
      rest()
      return
    }
    offset.value = withSpring(
      0,
      { ...SETTLE_SPRING, overshootClamping: true, velocity, reduceMotion: ReduceMotion.Never },
      (finished) => {
        'worklet'
        if (finished) {
          runOnJS(rest)()
        }
      }
    )
  }
  // A swiped-to tab opens where its peek was, then settles at the finger's speed.
  useLayoutEffect(() => {
    const arriving = arrivingRef.current?.tabId === activeTabId ? arrivingRef.current : null
    arrivingRef.current = null
    cancelAnimation(offset)
    offset.value = arriving ? offset.value + arriving.shift : 0
    uncover()
    settle(arriving?.velocity ?? 0)
  }, [activeTabId])
  // The tab let go to never showed: the page goes back to its place.
  useLayoutEffect(() => {
    if (!dragging && arrivingRef.current) {
      arrivingRef.current = null
      settle(0)
    }
  }, [dragging])
  // Callbacks run on JS: the session page is a web document, and stepping switches React state.
  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .runOnJS(true)
        .activeOffsetX([-DRAG_SLOP, DRAG_SLOP])
        .failOffsetY([-DRAG_SLOP, DRAG_SLOP])
        // Catches a settling page where it is; a drag isn't a tap, so the title drops its pressed look.
        .onStart(() => {
          cancelAnimation(offset)
          dragStart.value = offset.value
          setDragging(true)
        })
        .onFinalize(() => setDragging(false))
        .onUpdate((event) => {
          const { previous: prevStop, next: nextStop } = stopsRef.current
          const hasStop = event.translationX > 0 ? prevStop : nextStop
          offset.value = dragStart.value + event.translationX * (hasStop ? 1 : EDGE_RESISTANCE)
          uncover()
        })
        .onEnd((event, success) => {
          const {
            previous: prevStop,
            next: nextStop,
            switchSessionTab: switchTab
          } = stopsRef.current
          // oxlint-disable-next-line react/purity -- runs when the drag ends, never during render.
          dragEndedAtRef.current = Date.now()
          // A flick goes its own way, even from a page still settling; a slow drag goes where it was heading.
          const flicked = Math.abs(event.velocityX) > FLICK_VELOCITY
          const heading = projectedRelease(offset.value, event.velocityX)
          const direction = (flicked ? event.velocityX : heading) > 0 ? 1 : -1
          const target = direction === 1 ? prevStop : nextStop
          // An interrupted drag (touch cancelled, another gesture took over) never switches tabs.
          if (success && target && (flicked || Math.abs(heading) > pageWidth.value / 2)) {
            const shift = -direction * pageWidth.value
            arrivingRef.current = { tabId: target.tab.id, shift, velocity: event.velocityX }
            triggerSelection()
            switchTab(target.tab, { wakeWslDistro: true })
            return
          }
          settle(success ? event.velocityX * (target ? 1 : EDGE_RESISTANCE) : 0)
        }),
    [offset, dragStart, pageWidth]
  )
  const layerStyle = (place: -1 | 0 | 1) => () => {
    'worklet'
    const trackWidth = width.value
    if (place !== 0 && trackWidth <= 0) {
      return { transform: [{ translateX: 0 }], opacity: 0 }
    }
    const x = (offset.value / Math.max(pageWidth.value, 1) + place) * trackWidth
    const away = Math.min(Math.abs(x) / Math.max(trackWidth, 1), 1)
    return { transform: [{ translateX: x }], opacity: 1 - away * (1 - SIDE_OPACITY) }
  }
  // Web has no worklet plugin; mapper hooks need this explicit dependency list.
  const layerStyles = [
    useAnimatedStyle(layerStyle(-1), [offset, width, pageWidth]),
    useAnimatedStyle(layerStyle(0), [offset, width, pageWidth]),
    useAnimatedStyle(layerStyle(1), [offset, width, pageWidth])
  ]
  return {
    gesture,
    dragging,
    previous,
    next,
    layerStyles,
    onTrackLayout: (event: LayoutChangeEvent) => {
      width.value = event.nativeEvent.layout.width
    },
    tapIsDragEnd: () => Date.now() - dragEndedAtRef.current < DRAG_CLICK_WINDOW_MS
  }
}

export type MobileSessionTabSwipe = ReturnType<typeof useMobileSessionTabSwipe>
