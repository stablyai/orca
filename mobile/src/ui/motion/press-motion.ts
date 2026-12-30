import { StyleSheet } from 'react-native'
import { cssTransition } from '../../components/motion/css-transition'
import type { UiColors } from '../theme/tokens'
import { duration, ease } from './motion-tokens'

// Styles for a MotionView inside a Pressable's render function, shown in the touch-down frame.
// cssTransition runs natively on the UI thread and as real CSS on pages, from the live value.

const PRESSED_SCALE = 0.97

/** Press: scale 1 → 0.97 on touch-down, back on release. Reduce Motion drops the scale. */
export function pressScaleStyle(pressed: boolean, reduceMotion: boolean) {
  return {
    transform: [{ scale: pressed && !reduceMotion ? PRESSED_SCALE : 1 }],
    ...cssTransition(['transform'], pressed ? duration.press : duration.fast, ease.out)
  }
}

const PRESSED_OPACITY = 0.85

/** Button press: the scale plus a dim to 0.85. Reduce Motion drops the scale and keeps the dim. */
export function pressScaleDimStyle(pressed: boolean, reduceMotion: boolean) {
  return {
    transform: [{ scale: pressed && !reduceMotion ? PRESSED_SCALE : 1 }],
    opacity: pressed ? PRESSED_OPACITY : 1,
    ...cssTransition(['transform', 'opacity'], pressed ? duration.press : duration.fast, ease.out)
  }
}

/** Row tap: a highlight layer behind the row's content, on at once, fading out after. No scale. */
export function rowHighlightStyle(pressed: boolean, colors: UiColors) {
  return {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.fillPressed,
    opacity: pressed ? 1 : 0,
    ...cssTransition(['opacity'], pressed ? duration.instant : duration.fast, ease.out)
  }
}
