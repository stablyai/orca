import type { ReactNode } from 'react'
import type { LayoutChangeEvent, StyleProp, ViewStyle } from 'react-native'
import Animated, {
  FadeIn,
  ReduceMotion,
  withTiming,
  type LayoutAnimationsValues
} from 'react-native-reanimated'
import { HOME_EASE_OUT } from './home-tabs'

export const SECTION_MOVE_MS = 220
export const SECTION_FADE_MS = 180
// Further than this a slide would run over the rows between, so the section fades in where it now is.
const SECTION_GLIDE_MAX = 120

// LinearTransition's glide, written out: the native bundle leaves Reanimated's transition presets out.
function sectionLayout(values: LayoutAnimationsValues) {
  'worklet'
  const timing = { duration: SECTION_MOVE_MS, easing: HOME_EASE_OUT }
  const animations = {
    originY: withTiming(values.targetOriginY, timing),
    height: withTiming(values.targetHeight, timing)
  }
  if (Math.abs(values.targetOriginY - values.currentOriginY) > SECTION_GLIDE_MAX) {
    return {
      initialValues: { originY: values.targetOriginY, height: values.targetHeight, opacity: 0 },
      animations: {
        ...animations,
        opacity: withTiming(1, {
          duration: SECTION_FADE_MS,
          easing: HOME_EASE_OUT,
          reduceMotion: ReduceMotion.Never
        })
      }
    }
  }
  return {
    initialValues: { originY: values.currentOriginY, height: values.currentHeight },
    animations
  }
}
// Reduce Motion keeps this fade (the glide is what it drops), so Reanimated mustn't skip it.
const SECTION_ENTERING = FadeIn.duration(SECTION_FADE_MS)
  .easing(HOME_EASE_OUT)
  .reduceMotion(ReduceMotion.Never)

/** A section that fades in when it arrives and glides to its place when the ones above it change height. */
export function GlidingSection(props: {
  fades: boolean
  glides: boolean
  style: StyleProp<ViewStyle>
  onLayout: (event: LayoutChangeEvent) => void
  children: ReactNode
}) {
  return (
    <Animated.View
      style={props.style}
      onLayout={props.onLayout}
      entering={props.fades ? SECTION_ENTERING : undefined}
      layout={props.glides ? sectionLayout : undefined}
    >
      {props.children}
    </Animated.View>
  )
}
