import { cssTransition } from '../motion/css-transition'
import { EASE_OUT } from '../motion/sheet-motion-values'
import { feedback } from '../../theme/mobile-theme'

// The press looks. Each is a style for a `MotionView` (its CSS transitions run natively,
// and as real CSS transitions on pages), shown on press-in in the same frame.
// Tab-bar icons take `button`, never a scale.
//   row:     a list row or cell; colors.translucentFill under it, fading out 150 ms on release.
//   button:  icon and text buttons, chips, switches, segments; opacity 0.7 while held.
//   surface: cards, pills, the FAB; scales to 0.97 (100 ms in, 160 ms out). Reduce Motion drops it.
//   glass:   glass buttons; swell under the finger (1.1, or a touch when wide) and spring back, as iOS's do. Reduce Motion dims them.
type PressRole = 'row' | 'button' | 'surface' | 'glass'

const PRESS_FEEDBACK = {
  row: { releaseMs: 150 },
  button: { opacity: feedback.pressedOpacity },
  surface: { scale: 0.97, inMs: 100, outMs: 160 },
  glass: { scale: 1.1, wideScale: 1.025, inMs: 140, outMs: 320, curve: [0.34, 1.5, 0.64, 1] }
} as const

export function pressFeedbackStyle(
  role: PressRole,
  pressed: boolean,
  options: {
    fill: string
    reduceMotion: boolean
    /** glass: a full-width button swells less. */ wide?: boolean
  }
) {
  if (role === 'button') {
    return { opacity: pressed ? PRESS_FEEDBACK.button.opacity : 1 }
  }
  if (role === 'row') {
    return {
      backgroundColor: pressed ? options.fill : transparentOf(options.fill),
      ...cssTransition(['backgroundColor'], pressed ? 0 : PRESS_FEEDBACK.row.releaseMs, EASE_OUT)
    }
  }
  if (role === 'glass') {
    const { scale, wideScale, inMs, outMs, curve } = PRESS_FEEDBACK.glass
    const swell = options.wide ? wideScale : scale
    if (options.reduceMotion) {
      return { opacity: pressed ? PRESS_FEEDBACK.button.opacity : 1 }
    }
    return {
      transform: [{ scale: pressed ? swell : 1 }],
      ...cssTransition(['transform'], pressed ? inMs : outMs, pressed ? EASE_OUT : curve)
    }
  }
  const { scale, inMs, outMs } = PRESS_FEEDBACK.surface
  return {
    transform: [{ scale: pressed && !options.reduceMotion ? scale : 1 }],
    ...cssTransition(['transform'], pressed ? inMs : outMs, EASE_OUT)
  }
}

// Fading to plain `transparent` (black at zero) greys the fill on its way out.
function transparentOf(fill: string): string {
  const rgba = /^rgba?\(([^,]+),([^,]+),([^,)]+)/.exec(fill)
  return rgba === null ? 'transparent' : `rgba(${rgba[1]},${rgba[2]},${rgba[3]}, 0)`
}
