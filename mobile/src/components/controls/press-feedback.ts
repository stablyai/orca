import { useState } from 'react'
import { cssTransition } from '../motion/css-transition'
import { duration, ease, PRESS_OPACITY, PRESS_SCALE } from '../../ui/motion'
import { pressFillStyle, pressScaleStyle } from '../../ui/press'
import { paletteForScheme } from '../../theme/mobile-theme'
import { uiColorsForScheme } from '../../ui/theme/use-ui-colors'

// The three press looks, as Paper's Motion board draws them (`ui/press.ts`). Each is a style for a
// `MotionView` (native CSS transitions, real CSS on pages), shown on press-in in the same frame.
// Tab-bar icons take `button`, never a scale.
//   row:     a list row or cell; fill-pressed lands on touch-down and fades out in 150 ms.
//   button:  icon and text buttons, chips, switches, segments; opacity 0.85 while held.
//   surface: cards, pills, the FAB; scale 0.97 and opacity 0.85 (100 ms in, 150 out). Reduce Motion drops the scale.
export type PressRole = 'row' | 'button' | 'surface'

export const PRESS_FEEDBACK = {
  row: { releaseMs: duration.fast },
  button: { opacity: PRESS_OPACITY },
  surface: { scale: PRESS_SCALE, inMs: duration.press, outMs: duration.fast }
} as const

export function pressFeedbackStyle(
  role: PressRole,
  pressed: boolean,
  // `fill` is the caller's scheme wash (colors.translucentFill); rows map it to Paper's fill-pressed.
  options: { fill?: string; reduceMotion: boolean }
) {
  if (role === 'button') {
    return {
      opacity: pressed ? PRESS_FEEDBACK.button.opacity : 1,
      ...cssTransition(['opacity'], pressed ? duration.press : duration.fast, ease.out)
    }
  }
  if (role === 'row') {
    return pressFillStyle(pressed, rowFill(options.fill))
  }
  return pressScaleStyle(pressed, options.reduceMotion)
}

const DARK_WASH = paletteForScheme('dark').translucentFill

// Callers pass their scheme's old wash; rows take Paper's fill-pressed for that same scheme.
function rowFill(fill: string | undefined): string {
  return uiColorsForScheme(fill === DARK_WASH ? 'dark' : 'light').fillPressed
}

// Pressed as state, so a press look can sit on a MotionView inside a Pressable whose children stay
// plain nodes (render-function children are invisible to host-string test mocks).
export function usePressedState(): {
  pressed: boolean
  onPressIn: () => void
  onPressOut: () => void
} {
  const [pressed, setPressed] = useState(false)
  return { pressed, onPressIn: () => setPressed(true), onPressOut: () => setPressed(false) }
}
