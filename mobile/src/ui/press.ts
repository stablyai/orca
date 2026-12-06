import { cssTransition } from '../components/motion/css-transition'
import { duration, ease, PRESS_OPACITY, PRESS_SCALE } from './motion'

// Press looks from the Paper Motion board, as styles for a MotionView (native CSS transitions on
// the UI thread, real CSS on the page).

// Buttons and surfaces: scale to 0.97 in 100 ms, back in 150 ms. Reduce Motion keeps the opacity
// change, which explains state, and drops the scale.
export function pressScaleStyle(pressed: boolean, reduceMotion: boolean) {
  return {
    opacity: pressed ? PRESS_OPACITY : 1,
    transform: [{ scale: pressed && !reduceMotion ? PRESS_SCALE : 1 }],
    ...cssTransition(['transform', 'opacity'], pressed ? duration.press : duration.fast, ease.out)
  }
}

// Rows and plain icon buttons: the fill lands on touch-down and fades out in 150 ms. `rest` is the
// fill between presses (a tonal button's); without one the fill fades to clear.
export function pressFillStyle(pressed: boolean, fill: string, rest: string = clearOf(fill)) {
  return {
    backgroundColor: pressed ? fill : rest,
    ...cssTransition(['backgroundColor'], pressed ? duration.instant : duration.fast, ease.out)
  }
}

// The same colour at zero alpha, so the fade doesn't pass through grey.
export function clearOf(color: string): string {
  const hex = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(color)
  if (hex) {
    return `#${hex[1]}00`
  }
  const rgb = /^rgba?\(([^,]+),([^,]+),([^,)]+)/.exec(color)
  return rgb === null ? 'transparent' : `rgba(${rgb[1]},${rgb[2]},${rgb[3]}, 0)`
}
