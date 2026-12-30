import {
  CYCLE_MS,
  FRAME_COUNT,
  GRID_COLUMNS
} from '../../../../src/shared/agent-status/presentation/agent-working-braille'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Animated, Easing, type LayoutChangeEvent } from 'react-native'

// The page runs these as compositor animations instead (use-working-motion.web.ts).
export type WorkingMotion<Style> = { ref: (node: unknown) => void; style: Style | undefined }

function noRef(): void {}

type SpinStyle = { transform: { rotate: Animated.AnimatedInterpolation<string> }[] }

function createSpin(): { value: Animated.Value; style: SpinStyle } {
  const value = new Animated.Value(0)
  const rotate = value.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] })
  return { value, style: { transform: [{ rotate }] } }
}

function startSpin(value: Animated.Value): () => void {
  const animation = Animated.loop(
    Animated.timing(value, {
      toValue: 1,
      duration: 1000,
      easing: Easing.linear,
      // Decorative loops must not hold up interaction-scheduled list rendering.
      isInteraction: false,
      useNativeDriver: true
    })
  )
  animation.start()
  return () => animation.stop()
}

export function useWorkingRingRotation(active: boolean): WorkingMotion<SpinStyle> {
  const [own] = useState(createSpin)
  useEffect(() => {
    if (!active) {
      own.value.setValue(0)
      return undefined
    }
    return startSpin(own.value)
  }, [active, own])
  return { ref: noRef, style: own.style }
}

// A single native clock keeps every visible row in phase, including rows mounted mid-cycle.
let sharedFrame: Animated.Value | undefined
function getSharedFrame() {
  sharedFrame ??= new Animated.Value(0)
  return sharedFrame
}

// iOS interpolates between timing samples at 120 Hz. Duplicate boundaries keep the sprite on whole cells.
const cells = Array.from({ length: FRAME_COUNT + 1 }, (_, i) => i)
const inputRange = cells.flatMap((i) => [i - 0.5, i + 0.5])
const outputCells = cells.flatMap((i) => [i % FRAME_COUNT, i % FRAME_COUNT])
let subscribers = 0
function joinBrailleClock(frame: Animated.Value) {
  if (++subscribers === 1) {
    frame.setValue(0)
    Animated.loop(
      Animated.timing(frame, {
        toValue: FRAME_COUNT,
        duration: CYCLE_MS,
        easing: (t) => Math.floor(t * FRAME_COUNT) / FRAME_COUNT,
        isInteraction: false,
        useNativeDriver: true
      })
    ).start()
  }
  return () => {
    if (--subscribers === 0) {
      frame.stopAnimation()
    }
  }
}

type BrailleStyle = {
  transform: [
    { translateX: Animated.AnimatedInterpolation<number> },
    { translateY: Animated.AnimatedInterpolation<number> }
  ]
}

export function useWorkingBraille(active: boolean, size: number): WorkingMotion<BrailleStyle> {
  const [frame] = useState(getSharedFrame)
  useEffect(() => (active ? joinBrailleClock(frame) : undefined), [active, frame])
  const style = useMemo<BrailleStyle>(
    () => ({
      transform: [
        {
          translateX: frame.interpolate({
            inputRange,
            outputRange: outputCells.map((i) => -size * (i % GRID_COLUMNS))
          })
        },
        {
          translateY: frame.interpolate({
            inputRange,
            outputRange: outputCells.map((i) => -size * Math.floor(i / GRID_COLUMNS))
          })
        }
      ]
    }),
    [frame, size]
  )
  return { ref: noRef, style: active ? style : undefined }
}

/** Live-work text breathing between full and half opacity on desktop's animate-pulse curve. */
export function useWorkingPulse(active: boolean): WorkingMotion<{ opacity: Animated.Value }> {
  const opacityRef = useRef<Animated.Value | null>(null)
  if (opacityRef.current === null) {
    opacityRef.current = new Animated.Value(1)
  }
  const opacity = opacityRef.current
  useEffect(() => {
    if (!active) {
      opacity.setValue(1)
      return undefined
    }
    const to = (toValue: number) =>
      Animated.timing(opacity, {
        toValue,
        duration: 1000,
        easing: Easing.bezier(0.4, 0, 0.6, 1),
        isInteraction: false,
        useNativeDriver: true
      })
    const animation = Animated.loop(Animated.sequence([to(0.5), to(1)]))
    animation.start()
    return () => animation.stop()
  }, [active, opacity])
  return { ref: noRef, style: { opacity } }
}

// In segment widths, like the page's percent keyframes; ends past the track's right edge.
const SWEEP_END = 3.6

/** A busy line's segment sweeping across its track; transforms can't animate percents natively, so it measures itself. */
export function useWorkingSweep(active: boolean): WorkingMotion<{
  opacity: number
  transform: { translateX: Animated.AnimatedInterpolation<number> }[]
}> & { onLayout: ((event: LayoutChangeEvent) => void) | undefined } {
  const progressRef = useRef<Animated.Value | null>(null)
  if (progressRef.current === null) {
    progressRef.current = new Animated.Value(0)
  }
  const progress = progressRef.current
  const [segmentWidth, setSegmentWidth] = useState(0)
  useEffect(() => {
    if (!active) {
      progress.setValue(0)
      return undefined
    }
    const animation = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: 1400,
        easing: Easing.bezier(0.45, 0, 0.55, 1),
        isInteraction: false,
        useNativeDriver: true
      })
    )
    animation.start()
    return () => animation.stop()
  }, [active, progress])
  // A new node per render would re-attach to the native loop each time.
  const translateX = useMemo(
    () =>
      progress.interpolate({
        inputRange: [0, 1],
        outputRange: [-segmentWidth, segmentWidth * SWEEP_END]
      }),
    [progress, segmentWidth]
  )
  return {
    ref: noRef,
    // Unmeasured, it would sit still at the left edge for a frame.
    style: { opacity: segmentWidth === 0 ? 0 : 1, transform: [{ translateX }] },
    onLayout: (event) => setSegmentWidth(event.nativeEvent.layout.width)
  }
}

/** The page sweeps a band of light through live-work words (use-working-motion.web.ts); native text
 *  holds still beside its breathing glyph. */
export function useWorkingShimmer(
  _active: boolean,
  _base: string,
  _peak: string
): WorkingMotion<never> {
  return { ref: noRef, style: undefined }
}
