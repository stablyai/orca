import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, View, type HostInstance } from 'react-native'
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
  type WithTimingConfig
} from 'react-native-reanimated'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { noteRowsMoving } from '../../platform/repeat-tap'
// The same 200 ms as Reduce Motion's cross-fade: content fades while its box eases.
import {
  CONTENT_RESIZE_MS,
  REDUCED_MOTION_FADE_MS as CONTENT_FADE_MS,
  SHEET_CURVE
} from './content-resize-motion'

// DisclosureChevron turns on the same timing, so a disclosure's box and chevron move together.
const HEIGHT_TIMING = { duration: CONTENT_RESIZE_MS, easing: Easing.bezier(...SHEET_CURVE) }

/** Where the keyboard is going, and how what rides it gets there; null lands at once. */
export type KeyboardMove = { inset: number; timing: WithTimingConfig | null }

type AutoHeightProps = {
  children: ReactNode
  /** Caps the content box, so a ScrollView inside still scrolls once it is reached. */
  maxHeight?: number
  /** Over a keyboard, the box goes to the `room` left with each new `move`, in step with what else rides it. */
  keyboard?: { room: number; move: KeyboardMove }
  /**
   * Disclosure content: false shrinks to nothing with the content still drawn, and unmounts it
   * once closed, so a collapse never shows an empty box closing.
   */
  open?: boolean
  /** A lazily mounted disclosure opening from zero already knows its starting height. */
  startCollapsed?: boolean
}

/**
 * Eases its height to whatever its content measures, so a sheet that gains or loses rows grows
 * and shrinks instead of jumping. The first measurement lands without motion.
 */
export function AutoHeight({
  children,
  maxHeight,
  keyboard,
  open = true,
  startCollapsed = false
}: AutoHeightProps) {
  const reducedMotion = useReduceMotion()
  const [measured, setMeasured] = useState(startCollapsed)
  // The first measured height as a plain style: the animated height lands a frame after the commit
  // that takes the content out of flow, and the frame would have no height for that frame.
  const [firstHeight, setFirstHeight] = useState(0)
  const [contentMounted, setContentMounted] = useState(open)
  if (open && !contentMounted) {
    setContentMounted(true)
  }
  const height = useSharedValue(0)
  const content = useRef<HostInstance>(null)
  const room = keyboard?.room ?? Infinity
  const layout = useRef({ open, reducedMotion, room, height: 0, measured: startCollapsed })
  // The page bundle has no worklet plugin, so web mappers read only the dependency list.
  const frameStyle = useAnimatedStyle(
    () => (measured ? { height: height.value } : {}),
    [height, measured]
  )

  useLayoutEffect(() => {
    // A layout callback queued while open can arrive after the collapse.
    layout.current.open = open
    layout.current.reducedMotion = reducedMotion
    layout.current.room = room
  }, [open, reducedMotion, room])

  const move = keyboard?.move
  useLayoutEffect(() => {
    // Read here, as the layout event comes a frame after the rest has set off.
    const now = content.current?.getBoundingClientRect().height
    if (move && now && layout.current.measured) {
      layout.current.height = now
      easeHeight(height, Math.min(now, layout.current.room), move.timing)
    }
  }, [height, move])

  useEffect(() => {
    if (!measured) {
      return
    }
    // A reopen mid-collapse gets no new layout, so head back to the content's last height.
    const next = open ? Math.min(layout.current.height, layout.current.room) : 0
    easeHeight(height, next, reducedMotion ? null : HEIGHT_TIMING, () => {
      if (!open) {
        setContentMounted(false)
      }
    })
  }, [height, measured, open, reducedMotion])

  return (
    <Animated.View style={[styles.frame, measured && { height: firstHeight }, frameStyle]}>
      <View
        ref={content}
        style={[
          measured ? styles.contentMeasured : null,
          maxHeight === undefined ? null : { maxHeight }
        ]}
        onLayout={(event) => {
          const { width, height: next } = event.nativeEvent.layout
          if (width === 0) {
            return
          }
          const known = Math.abs(next - layout.current.height) < 1
          layout.current.height = next
          const shown = Math.min(next, layout.current.room)
          if (!layout.current.measured) {
            layout.current.measured = true
            const initial = layout.current.open ? shown : 0
            height.value = initial
            setFirstHeight(initial)
            setMeasured(true)
            return
          }
          // On its way there with the keyboard already.
          if (layout.current.open && !known) {
            easeHeight(height, shown, layout.current.reducedMotion ? null : HEIGHT_TIMING)
          }
        }}
      >
        {contentMounted ? children : null}
      </View>
    </Animated.View>
  )
}

/**
 * A banner that comes and goes: pass it as the child, or nothing to hide it. Its box eases open
 * and closed while the content fades, and the last banner stays drawn while it leaves.
 * `animateHeight={false}` resizes once instead, for content above a terminal or page whose every
 * resize refits it.
 */
export function Presence({
  children,
  animateHeight = true
}: {
  children: ReactNode
  animateHeight?: boolean
}) {
  const shown = children !== null && children !== undefined && children !== false
  const [last, setLast] = useState<ReactNode>(shown ? children : null)
  if (shown && last !== children) {
    setLast(children)
  }
  const [present, setPresent] = useState(shown)
  if (shown && !present) {
    setPresent(true)
  }
  const opacity = useSharedValue(shown ? 1 : 0)
  const fadeTarget = useRef(shown ? 1 : 0)
  useEffect(() => {
    // Fade only when the target changes: a mount runs no frames, and a quick hide-and-show still
    // replaces the fade-out (whose callback then reports unfinished) instead of skipping it.
    // Hiding the screen cancels a running fade, so a value short of its target fades on from there.
    const target = shown ? 1 : 0
    if (target === fadeTarget.current && opacity.value === target) {
      return
    }
    fadeTarget.current = target
    opacity.value = withTiming(target, { duration: CONTENT_FADE_MS }, (finished) => {
      if (finished && !shown) {
        runOnJS(setPresent)(false)
      }
    })
  }, [opacity, shown])
  // The page bundle has no worklet plugin, so web mappers read only the dependency list.
  const fadeStyle = useAnimatedStyle(() => ({ opacity: opacity.value }), [opacity])
  const content = (
    // On its way out it takes no taps, so nothing on it runs twice.
    <Animated.View style={fadeStyle} pointerEvents={shown ? undefined : 'none'}>
      {shown ? children : last}
    </Animated.View>
  )
  if (animateHeight) {
    return <AutoHeight open={shown}>{content}</AutoHeight>
  }
  return present ? content : null
}

function easeHeight(
  height: SharedValue<number>,
  next: number,
  timing: WithTimingConfig | null,
  onDone?: () => void
): void {
  // Already there (a first measurement, an unchanged layout): the write stops any motion, no frames run.
  if (timing === null || Math.abs(height.value - next) < 1) {
    height.value = next
    onDone?.()
    return
  }
  noteRowsMoving(timing.duration ?? 0)
  height.value = withTiming(next, timing, (finished) => {
    if (finished && onDone) {
      runOnJS(onDone)()
    }
  })
}

const styles = StyleSheet.create({
  frame: { overflow: 'hidden' },
  // Out of flow once measured, so it keeps its natural height while the frame animates around it.
  contentMeasured: { position: 'absolute', top: 0, left: 0, right: 0 }
})
