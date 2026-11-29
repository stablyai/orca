import { cubicBezier } from 'react-native-reanimated'
import { EASE_OUT } from '../motion/sheet-motion-values'
import { feedback } from '../../theme/mobile-theme'

// The three press looks. Each is a style for a Reanimated `Animated.View` (its CSS transitions
// run natively and as real CSS transitions on pages), shown on press-in in the same frame.
// Tab-bar icons take `button`, never a scale.
//   row:     a list row or cell; colors.translucentFill under it, fading out 150 ms on release.
//   button:  icon and text buttons, chips, switches, segments; opacity 0.7 while held.
//   surface: cards, pills, the FAB; scales to 0.97 (100 ms in, 160 ms out). Reduce Motion drops it.
export type PressRole = 'row' | 'button' | 'surface'

export const PRESS_FEEDBACK = {
  row: { releaseMs: 150 },
  button: { opacity: feedback.pressedOpacity },
  surface: { scale: 0.97, inMs: 100, outMs: 160 }
} as const

const EASING = cubicBezier(...EASE_OUT)

export function pressFeedbackStyle(
  role: PressRole,
  pressed: boolean,
  options: { fill: string; reduceMotion: boolean }
) {
  if (role === 'button') {
    return { opacity: pressed ? PRESS_FEEDBACK.button.opacity : 1 }
  }
  if (role === 'row') {
    return {
      backgroundColor: pressed ? options.fill : transparentOf(options.fill),
      transitionProperty: 'backgroundColor',
      transitionDuration: pressed ? 0 : PRESS_FEEDBACK.row.releaseMs,
      transitionTimingFunction: EASING
    } as const
  }
  const { scale, inMs, outMs } = PRESS_FEEDBACK.surface
  return {
    transform: [{ scale: pressed && !options.reduceMotion ? scale : 1 }],
    transitionProperty: 'transform',
    transitionDuration: pressed ? inMs : outMs,
    transitionTimingFunction: EASING
  } as const
}

// Fading to plain `transparent` (black at zero) greys the fill on its way out.
function transparentOf(fill: string): string {
  const rgba = /^rgba?\(([^,]+),([^,]+),([^,)]+)/.exec(fill)
  return rgba === null ? 'transparent' : `rgba(${rgba[1]},${rgba[2]},${rgba[3]}, 0)`
}
