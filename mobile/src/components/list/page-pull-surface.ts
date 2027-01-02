import { readReduceMotion } from '../../platform/accessibility/use-reduced-motion.web'
import {
  indicatorY,
  liveOffset,
  PULL_THRESHOLD,
  RING_DEG,
  settleMotions,
  spinGlyph,
  translate
} from './page-pull-motion'

/** What a pull draws: the list's offset, the spinner riding above it, and the held spin. */
export function createPullSurface(
  scroller: HTMLElement,
  indicator: HTMLElement,
  glyph: HTMLElement
) {
  const restTransform = scroller.style.transform
  let offset = 0
  let held = false
  let motions: Animation[] = []
  let spin: Animation | null = null

  function paint(next: number, turn = true): void {
    offset = next
    scroller.style.transform = next === 0 ? restTransform : translate(next)
    indicator.style.transform = translate(indicatorY(next))
    if (held) {
      indicator.style.opacity = '1'
      return
    }
    const progress = Math.min(1, next / PULL_THRESHOLD)
    indicator.style.opacity = String(progress)
    if (turn) {
      // Reduce Motion's hourglass stands still.
      glyph.style.transform = readReduceMotion() ? '' : `rotate(${progress * RING_DEG}deg)`
    }
  }

  // Catches a settle in flight where it has the list now.
  function stopMotions(): void {
    if (motions.length === 0) {
      return
    }
    const live = liveOffset(scroller)
    for (const motion of motions) {
      motion.cancel()
    }
    motions = []
    paint(Math.max(0, live), false)
  }

  function settle(to: number, speed: number): void {
    stopMotions()
    const from = offset
    const fromOpacity = indicator.style.opacity || '0'
    paint(to, false)
    if (from === to) {
      return
    }
    const settling = settleMotions(scroller, indicator, { from, to, fromOpacity, speed })
    motions = settling
    // The inline style already holds the end, so a finished settle lets go of its layers.
    settling[0]?.addEventListener('finish', () => {
      if (motions === settling) {
        for (const motion of settling) {
          motion.cancel()
        }
        motions = []
      }
    })
  }

  function hold(): void {
    held = true
    indicator.style.opacity = '1'
    // Called again on each render while held, so turning Reduce Motion on mid-refresh stills the hourglass.
    if (readReduceMotion()) {
      spin?.cancel()
      spin = null
      glyph.style.transform = ''
    } else if (spin === null) {
      spin = spinGlyph(glyph)
    }
  }

  // Stops the spin where it is, so the ring fades out without jumping back.
  function unhold(): void {
    held = false
    if (spin !== null) {
      glyph.style.transform = getComputedStyle(glyph).transform
      spin.cancel()
      spin = null
    }
  }

  // Parks the spinner above the clip before anything holds it.
  paint(0)

  return {
    offset: () => offset,
    held: () => held,
    paint,
    stopMotions,
    settle,
    hold,
    unhold,
    dispose: () => {
      for (const motion of motions) {
        motion.cancel()
      }
      spin?.cancel()
      scroller.style.transform = restTransform
    }
  }
}
