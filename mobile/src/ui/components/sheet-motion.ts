// The Sheet's geometry as one translateY: 0 is the large detent, `full` is parked below the screen.
// Plain worklets so the pan runs them on the UI thread natively and on JS on the page.
import { Easing, ReduceMotion } from 'react-native-reanimated'
import { RUBBER_BAND, projectedRelease } from '../../components/motion/gesture-release-motion'
import { ease } from '../motion/motion-tokens'

export type SheetDetent = 'medium' | 'large'

export type SheetStops = {
  // The sheet's height at the large detent; also its offset when closed.
  readonly full: number
  readonly medium: number
}

// Paper's phone: large is the screen less the top inset (812 of 874), medium half the screen (437).
export function sheetStops(windowHeight: number, topInset: number): SheetStops {
  const full = Math.max(windowHeight - topInset, 0)
  return { full, medium: Math.max(full - Math.round(windowHeight / 2), 0) }
}

export function detentOffset(detent: SheetDetent, stops: SheetStops): number {
  'worklet'
  return detent === 'large' ? 0 : stops.medium
}

/** Where the finger puts the sheet: free downward, resisted above the top and, when it can't close, below medium. */
export function followFinger(offset: number, stops: SheetStops, canClose: boolean): number {
  'worklet'
  if (offset < 0) {
    return offset * RUBBER_BAND.sheet
  }
  if (!canClose && offset > stops.medium) {
    return stops.medium + (offset - stops.medium) * RUBBER_BAND.sheet
  }
  return offset
}

/** The stop nearest to where the release would coast to, so a flick counts as much as distance. */
export function releaseStop(
  offset: number,
  velocity: number,
  stops: SheetStops,
  canClose: boolean
): number {
  'worklet'
  const projected = projectedRelease(offset, velocity)
  const candidates = canClose ? [0, stops.medium, stops.full] : [0, stops.medium]
  let nearest = 0
  for (const stop of candidates) {
    if (Math.abs(projected - stop) < Math.abs(projected - nearest)) {
      nearest = stop
    }
  }
  return nearest
}

/** Scrim opacity: full at or above medium, gone when the sheet is. */
export function scrimFor(offset: number, stops: SheetStops): number {
  'worklet'
  const range = stops.full - stops.medium
  if (range <= 0) {
    return 1
  }
  return Math.min(Math.max((stops.full - offset) / range, 0), 1)
}

/** Opacity timing; Never, because under Reduce Motion this fade is what replaces the slide. */
export function fadeTiming(ms: number) {
  'worklet'
  return { duration: ms, easing: Easing.bezier(...ease.out), reduceMotion: ReduceMotion.Never }
}
