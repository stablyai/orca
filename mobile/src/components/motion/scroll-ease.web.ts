import { Easing } from 'react-native'
import { readReduceMotion } from '../../platform/accessibility/use-reduced-motion.web'
import { CONTENT_RESIZE_MS, SHEET_CURVE, SHEET_PRESENT_MS } from './sheet-motion-values'

let curve: ((t: number) => number) | null = null
// Built on first use, so modules that only import this one don't need RN's Easing.
export const scrollEase = (t: number): number => (curve ??= Easing.bezier(...SHEET_CURVE))(t)

/** Longer moves take longer, from a content resize to a sheet's entrance. */
export function scrollEaseMs(distance: number, viewHeight: number): number {
  if (readReduceMotion() || distance < 1) {
    return 0
  }
  const share = Math.min(1, distance / Math.max(1, viewHeight))
  return Math.round(CONTENT_RESIZE_MS + (SHEET_PRESENT_MS - CONTENT_RESIZE_MS) * share)
}

/**
 * Eases a page scroller home. `place` gets the signed distance still to go, at once and then every
 * frame, and sets the scroll from it, so a target that moves meanwhile is still hit. A move of more
 * than a screen starts one screen away: iOS cannot draw the rows between fast enough to show them.
 */
export function glideScroll(args: {
  distance: number
  viewHeight: number
  place: (left: number) => void
  done: () => void
}): () => void {
  const { distance, viewHeight, place, done } = args
  const from = Math.max(-viewHeight, Math.min(viewHeight, distance))
  const ms = scrollEaseMs(Math.abs(from), viewHeight)
  const start = performance.now()
  let frame: number | null = null
  const step = (): void => {
    const p = ms <= 0 ? 1 : Math.min(1, (performance.now() - start) / ms)
    place(p >= 1 ? 0 : from * (1 - scrollEase(p)))
    frame = p >= 1 ? null : requestAnimationFrame(step)
    if (p >= 1) {
      done()
    }
  }
  step()
  return () => {
    if (frame !== null) {
      cancelAnimationFrame(frame)
      frame = null
    }
  }
}
