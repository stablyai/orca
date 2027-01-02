import { useEffect, useMemo, useRef, useState } from 'react'
import { Keyboard } from 'react-native'
import { Gesture } from 'react-native-gesture-handler'
import {
  ReduceMotion,
  cancelAnimation,
  runOnJS,
  useSharedValue,
  withSpring,
  withTiming
} from 'react-native-reanimated'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { REDUCED_MOTION_FADE_MS, SETTLE_SPRING } from '../../components/motion/sheet-motion-values'
import { useBackClaim } from '../../navigation/use-back-claim'
import { useRouteShown } from '../../navigation/route-shown'
import { SESSION_DOCK_MIN_MAIN_WIDTH } from '../session-panel-host'
import { HOST_DOCK_MIN_WIDTH } from '../../storage/preferences'
import { triggerEdgeBump } from '../../platform/haptics/haptics'

/** Minimum strip of the session card kept visible at the left edge while the sidebar is open. */
const SIDEBAR_PEEK = 80
/** Maximum width of the undocked sliding sidebar on wider stages (matches widest portrait phones). */
const SIDEBAR_MAX_WIDTH = 360
/** The docked column's width on wide screens. */
export const SIDEBAR_DOCKED_WIDTH = 320
const DRAG_SLOP = 10
const FLICK_VELOCITY = 500
// A release lands where the card would be this long after, at the finger's speed.
const RELEASE_PROJECTION_S = 0.2
// iOS's rubber band: past fully open the card follows ever less of the drag.
const RUBBER_BAND = 0.55
const DRAG_RELEASE_SPRING = { duration: 350, dampingRatio: 0.9, overshootClamping: true }
// On the web, releasing a drag also clicks what it ended over.
const DRAG_CLICK_WINDOW_MS = 400

function banded(progress: number): number {
  return progress <= 0 ? 0 : progress <= 1 ? progress : 2 - 1 / ((progress - 1) * RUBBER_BAND + 1)
}

export function undockedSidebarWidth(stageWidth: number): number {
  'worklet'
  return Math.max(Math.min(stageWidth - SIDEBAR_PEEK, SIDEBAR_MAX_WIDTH), 0)
}

function undockedSidebarPeek(stageWidth: number): number {
  'worklet'
  return stageWidth > 0 ? stageWidth - undockedSidebarWidth(stageWidth) : SIDEBAR_PEEK
}

/**
 * The tabs sidebar's state: one progress value (0 closed, 1 open) that the card, the panel and
 * their shadow all read, so a reversed drag can never leave them out of step. Docked, it's a
 * column that shows or hides with no motion.
 */
export function useMobileSessionSidebar(wideLayout: boolean) {
  const [stageWidth, setStageWidth] = useState(0)
  // Docks only where the session keeps a usable width beside it (the host list may share the row),
  // and a source control or files panel still docks beside the session as before.
  const docked =
    wideLayout &&
    stageWidth >= SIDEBAR_DOCKED_WIDTH + HOST_DOCK_MIN_WIDTH + SESSION_DOCK_MIN_MAIN_WIDTH
  const [open, setOpen] = useState(false)
  // Drawn from its first frame until it has closed, so a closed sidebar builds no rows.
  const [shown, setShown] = useState(false)
  const progress = useSharedValue(0)
  const width = useSharedValue(0)
  const dragStart = useSharedValue(0)
  const reducedMotion = useReduceMotion()
  const dragEndedAtRef = useRef(0)
  // Back takes the sidebar from a finger still down, so the rest of that drag is ignored.
  const dragHeldRef = useRef(false)
  // Android's edge Back swipe cancels the page's touch first, and that Back is not the sidebar's.
  const dragCancelledRef = useRef(false)
  const openRef = useRef(open)
  useEffect(() => {
    openRef.current = open
  })

  const hide = () => setShown(false)
  const settle = (target: 0 | 1, velocity?: number) => {
    dragCancelledRef.current = false
    setOpen(target === 1)
    if (target === 1) {
      setShown(true)
      // The keyboard belongs to the tab being set aside.
      Keyboard.dismiss()
    }
    if (docked) {
      progress.value = target
      if (target === 0) {
        hide()
      }
      return
    }
    const done = (finished?: boolean) => {
      'worklet'
      if (finished && target === 0) {
        runOnJS(hide)()
      }
    }
    // Never: under Reduce Motion this fade is what replaces the slide, so it must not be skipped too.
    progress.value = reducedMotion
      ? withTiming(
          target,
          { duration: REDUCED_MOTION_FADE_MS, reduceMotion: ReduceMotion.Never },
          done
        )
      : withSpring(
          target,
          velocity === undefined
            ? { ...SETTLE_SPRING, reduceMotion: ReduceMotion.Never }
            : { ...DRAG_RELEASE_SPRING, velocity, reduceMotion: ReduceMotion.Never },
          done
        )
  }
  const close = () => settle(0)
  const toggle = () => settle(openRef.current ? 0 : 1)

  // A page pushed over the open sidebar closes it unseen once it covers the session, so Back and
  // anything that returns to the session land on the session, and the push is the tap's only motion.
  const routeShown = useRouteShown()
  useEffect(() => {
    if (!routeShown && openRef.current && !docked) {
      cancelAnimation(progress)
      progress.value = 0
      setOpen(false)
      hide()
    }
  }, [routeShown])

  // While any of it shows (mid-drag and closing too), Back (Android Back, the iOS edge swipe) closes
  // the sidebar before leaving the workspace; `open` alone turns true only once a drag is released.
  useBackClaim(
    shown && !docked
      ? () => {
          if (dragCancelledRef.current && !openRef.current) {
            return false
          }
          dragHeldRef.current = false
          settle(0)
          return true
        }
      : null
  )

  // The card follows the finger 1:1 from where it was caught, and the release carries its speed.
  // One set of phases for every drag: the card (gesture handler) and the page's own swipe.
  const dragBegin = () => {
    dragHeldRef.current = true
    dragCancelledRef.current = false
    cancelAnimation(progress)
    dragStart.value = progress.value
    setShown(true)
  }
  const dragFollow = (translationX: number) => {
    if (!dragHeldRef.current) {
      return
    }
    const travel = Math.max(undockedSidebarWidth(width.value), 1)
    // A capped sidebar leaves the finger more room past open than the peek a phone has.
    const furthest = 1 + SIDEBAR_PEEK / travel
    progress.value = banded(Math.min(dragStart.value - translationX / travel, furthest))
  }
  const dragEnd = (velocityX: number, success: boolean) => {
    // oxlint-disable-next-line react/purity -- runs when the drag ends, never during render.
    dragEndedAtRef.current = Date.now()
    if (!dragHeldRef.current) {
      return
    }
    const travel = Math.max(undockedSidebarWidth(width.value), 1)
    const velocity = -velocityX / travel
    const projected = progress.value + velocity * RELEASE_PROJECTION_S
    const target: 0 | 1 = !success
      ? openRef.current
        ? 1
        : 0
      : Math.abs(velocityX) > FLICK_VELOCITY
        ? velocityX < 0
          ? 1
          : 0
        : projected > 0.5
          ? 1
          : 0
    if (target !== (openRef.current ? 1 : 0)) {
      triggerEdgeBump()
    }
    settle(target, velocity)
    dragCancelledRef.current = !success
  }
  const dragHandlersRef = useRef({ begin: dragBegin, follow: dragFollow, end: dragEnd })
  useEffect(() => {
    dragHandlersRef.current = { begin: dragBegin, follow: dragFollow, end: dragEnd }
  })
  const makeDrag = (activeOffsetX: number | [number, number], enabled: boolean) =>
    Gesture.Pan()
      .runOnJS(true)
      .enabled(enabled)
      .activeOffsetX(activeOffsetX)
      .failOffsetY([-DRAG_SLOP, DRAG_SLOP])
      .onStart(() => dragHandlersRef.current.begin())
      .onUpdate((event) => dragHandlersRef.current.follow(event.translationX))
      .onEnd((event, success) => dragHandlersRef.current.end(event.velocityX, success))
  // Memoized so toggling shown/open on drag start never tears down RNGH handlers or re-renders chat content.
  const cardDrag = useMemo(() => makeDrag([-DRAG_SLOP, DRAG_SLOP], !docked), [docked])
  const pageDrag = useMemo(
    () =>
      docked
        ? null
        : {
            begin: () => dragHandlersRef.current.begin(),
            follow: (translationX: number) => dragHandlersRef.current.follow(translationX),
            end: (velocityX: number, success: boolean) =>
              dragHandlersRef.current.end(velocityX, success)
          },
    [docked]
  )

  return {
    docked,
    // Only the sliding drawer loses title space to the visible strip of the session.
    wrapTabTitles: stageWidth > 0 && undockedSidebarWidth(stageWidth) < SIDEBAR_MAX_WIDTH,
    onStageLayout: (stage: number) => {
      // Ignore display: none zero widths while another stack screen covers this one, so docked stays true.
      if (stage <= 0) {
        return
      }
      width.value = stage
      setStageWidth(stage)
    },
    open,
    shown,
    progress,
    width,
    peekWidth: undockedSidebarPeek(stageWidth),
    reducedMotion,
    toggle,
    close,
    /** Dragging the card either way, once it's aside. */
    cardDrag,
    /** A drag the page recognised itself (a swipe across the chat), driven through the same phases. */
    pageDrag,
    /** A tap on the card that isn't the end of a drag. */
    tapIsDragEnd: () => Date.now() - dragEndedAtRef.current < DRAG_CLICK_WINDOW_MS
  }
}

export type MobileSessionSidebar = ReturnType<typeof useMobileSessionSidebar>
