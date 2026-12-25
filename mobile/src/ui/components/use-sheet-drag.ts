import { useMemo } from 'react'
import { Gesture } from 'react-native-gesture-handler'
import {
  cancelAnimation,
  runOnJS,
  useAnimatedScrollHandler,
  useSharedValue,
  type SharedValue
} from 'react-native-reanimated'
import {
  followFinger,
  releaseStop,
  scrimFor,
  type SheetDetent,
  type SheetStops
} from './sheet-motion'

// A pan needs this much travel before it takes the sheet, so taps inside still land.
const PAN_ACTIVATION = 8
const SCROLL_TOP_EPSILON = 1

type SheetDragArgs = {
  offset: SharedValue<number>
  scrim: SharedValue<number>
  /** True from the moment the sheet starts leaving; no drag catches it after that. */
  exiting: SharedValue<boolean>
  stops: SheetStops
  canClose: boolean
  /** At large the content scrolls, and only a pull down from its top takes the sheet. */
  contentScrolls: boolean
  /** Worklets: the release that leaves, and the one that lands on a detent. */
  closeFromDrag: (velocity: number) => void
  settle: (to: number, velocity: number) => void
  /** On the JS thread once a release lands on a detent. */
  caught: (to: SheetDetent, changed: boolean, askToDismiss: boolean) => void
}

/** The finger moves the sheet 1:1; release coasts to the nearest stop with the finger's speed. */
export function useSheetDrag(args: SheetDragArgs) {
  const { offset, scrim, exiting, stops, canClose, contentScrolls } = args
  const { closeFromDrag, settle, caught } = args
  const dragStart = useSharedValue(0)
  const dragFrom = useSharedValue(0)
  const following = useSharedValue(false)
  const scrollY = useSharedValue(0)

  const gestures = useMemo(() => {
    const scroll = Gesture.Native()
    const pan = (fromContent: boolean) =>
      Gesture.Pan()
        .activeOffsetY([-PAN_ACTIVATION, PAN_ACTIVATION])
        .simultaneousWithExternalGesture(scroll)
        .onStart(() => {
          following.set(false)
        })
        .onUpdate((event) => {
          if (exiting.get()) {
            return
          }
          if (!following.get()) {
            if (
              fromContent &&
              contentScrolls &&
              (scrollY.get() > SCROLL_TOP_EPSILON || event.translationY < 0)
            ) {
              return
            }
            cancelAnimation(offset)
            cancelAnimation(scrim)
            dragStart.set(offset.get() - event.translationY)
            dragFrom.set(offset.get() < stops.medium / 2 ? 0 : stops.medium)
            following.set(true)
          }
          const next = followFinger(dragStart.get() + event.translationY, stops, canClose)
          offset.set(next)
          scrim.set(scrimFor(next, stops))
        })
        .onEnd((event) => {
          if (!following.get() || exiting.get()) {
            return
          }
          following.set(false)
          const velocity = event.velocityY
          const to = releaseStop(offset.get(), velocity, stops, canClose)
          if (to === stops.full) {
            closeFromDrag(velocity)
            return
          }
          settle(to, velocity)
          // Judged on the finger, not the resisted sheet, so a slow full pull still asks.
          const finger = dragStart.get() + event.translationY
          const askToDismiss =
            !canClose && releaseStop(finger, velocity, stops, true) === stops.full
          runOnJS(caught)(to === 0 ? 'large' : 'medium', to !== dragFrom.get(), askToDismiss)
        })
    return { scroll, header: pan(false), content: pan(true) }
  }, [
    canClose,
    caught,
    closeFromDrag,
    contentScrolls,
    dragFrom,
    dragStart,
    exiting,
    following,
    offset,
    scrim,
    scrollY,
    settle,
    stops
  ])

  const scrollHandler = useAnimatedScrollHandler({
    onScroll: (event) => {
      scrollY.set(event.contentOffset.y)
    }
  })

  return { gestures, scrollHandler, scrollY }
}
