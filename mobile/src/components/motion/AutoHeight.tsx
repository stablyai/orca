import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue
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

type AutoHeightProps = {
  children: ReactNode
  /** Caps the content box, so a ScrollView inside still scrolls once it is reached. */
  maxHeight?: number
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
  const layout = useRef({ open, reducedMotion, height: 0, measured: startCollapsed })
  // The page bundle has no worklet plugin, so web mappers read only the dependency list.
  const frameStyle = useAnimatedStyle(
    () => (measured ? { height: height.value } : {}),
    [height, measured]
  )

  useLayoutEffect(() => {
    // A layout callback queued while open can arrive after the collapse.
    layout.current.open = open
    layout.current.reducedMotion = reducedMotion
  }, [open, reducedMotion])

  useEffect(() => {
    if (!measured) {
      return
    }
    // A reopen mid-collapse gets no new layout, so head back to the content's last height.
    easeHeight(height, open ? layout.current.height : 0, reducedMotion, () => {
      if (!open) {
        setContentMounted(false)
      }
    })
  }, [height, measured, open, reducedMotion])

  return (
    <Animated.View style={[styles.frame, measured && { height: firstHeight }, frameStyle]}>
      <View
        style={[
          measured ? styles.contentMeasured : null,
          maxHeight === undefined ? null : { maxHeight }
        ]}
        onLayout={(event) => {
          const next = event.nativeEvent.layout.height
          layout.current.height = next
          if (!layout.current.measured) {
            layout.current.measured = true
            const initial = layout.current.open ? next : 0
            height.value = initial
            setFirstHeight(initial)
            setMeasured(true)
            return
          }
          if (layout.current.open) {
            easeHeight(height, next, layout.current.reducedMotion)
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
  reducedMotion: boolean,
  onDone?: () => void
): void {
  // Already there (a first measurement, an unchanged layout): the write stops any motion, no frames run.
  if (reducedMotion || height.value === next) {
    height.value = next
    onDone?.()
    return
  }
  noteRowsMoving(CONTENT_RESIZE_MS)
  height.value = withTiming(next, HEIGHT_TIMING, (finished) => {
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
