import {
  CYCLE_MS,
  FRAME_COUNT,
  GRID_COLUMNS,
  GRID_ROWS
} from '../../../../src/shared/agent-status/presentation/agent-working-braille'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { TextStyle } from 'react-native'
import type { WorkingMotion } from './use-working-motion'
import { useRouteShown } from '../../navigation/route-shown'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'

// Web Animations on the element run on the compositor, so a busy page cannot stall them the way
// a JS-driven Animated loop is stalled; every ring shares one phase, like desktop's spinner.
function useElementLoop(
  active: boolean,
  keyframes: Keyframe[],
  options: KeyframeAnimationOptions,
  sharePhase = true
): (node: unknown) => void {
  // A covered screen stays laid out, so nothing else stops its loops.
  const running = useRouteShown() && active
  const [element, setElement] = useState<HTMLElement | null>(null)
  const ref = useCallback(
    (node: unknown) => setElement(node instanceof HTMLElement ? node : null),
    []
  )
  useEffect(() => {
    if (!running || element === null || typeof element.animate !== 'function') {
      return undefined
    }
    const animation = element.animate(keyframes, { ...options, iterations: Infinity })
    if (sharePhase) {
      animation.startTime = 0
    }
    // The chat footer stays mounted while reading older messages. Resume on the shared phase.
    let observer: IntersectionObserver | undefined
    if (
      (keyframes === BRAILLE || keyframes === PULSE || keyframes === SHIMMER) &&
      typeof IntersectionObserver === 'function'
    ) {
      observer = new IntersectionObserver((entries) => {
        if (animation.playState === 'idle') {
          return
        }
        if (entries.at(-1)?.isIntersecting) {
          animation.startTime = 0
        } else {
          animation.pause()
        }
      })
      observer.observe(element)
    }
    return () => {
      observer?.disconnect()
      animation.cancel()
    }
  }, [running, element, keyframes, options, sharePhase])
  return ref
}

const SPIN: Keyframe[] = [{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }]
const SPIN_TIMING: KeyframeAnimationOptions = { duration: 1000, easing: 'linear' }
// Desktop's animate-pulse: the curve eases each half of the 2s breath.
const PULSE_CURVE = 'cubic-bezier(0.4, 0, 0.6, 1)'
const PULSE: Keyframe[] = [
  { opacity: 1, easing: PULSE_CURVE },
  { opacity: 0.5, easing: PULSE_CURVE },
  { opacity: 1 }
]
const PULSE_TIMING: KeyframeAnimationOptions = { duration: 2000 }
const SWEEP: Keyframe[] = [{ transform: 'translateX(-100%)' }, { transform: 'translateX(360%)' }]
const SWEEP_TIMING: KeyframeAnimationOptions = {
  duration: 1400,
  easing: 'cubic-bezier(0.45, 0, 0.55, 1)'
}

export function useWorkingRingRotation(active: boolean): WorkingMotion<never> {
  return { ref: useElementLoop(active, SPIN, SPIN_TIMING), style: undefined }
}

const BRAILLE: Keyframe[] = Array.from({ length: FRAME_COUNT }, (_, index) => ({
  offset: index / FRAME_COUNT,
  transform: `translate(${(-100 * (index % GRID_COLUMNS)) / GRID_COLUMNS}%, ${(-100 * Math.floor(index / GRID_COLUMNS)) / GRID_ROWS}%)`,
  easing: 'step-end'
}))
const BRAILLE_TIMING: KeyframeAnimationOptions = { duration: CYCLE_MS }

export function useWorkingBraille(active: boolean, _size: number): WorkingMotion<never> {
  return { ref: useElementLoop(active, BRAILLE, BRAILLE_TIMING), style: undefined }
}

export function useWorkingPulse(active: boolean): WorkingMotion<never> {
  return { ref: useElementLoop(active, PULSE, PULSE_TIMING), style: undefined }
}

// Percent keyframes follow the segment's own width, so the page needs no layout pass.
// Each reveal starts at the left edge: a shared phase could show a short reveal only as it exits right.
export function useWorkingSweep(active: boolean): WorkingMotion<never> & { onLayout: undefined } {
  return {
    ref: useElementLoop(active, SWEEP, SWEEP_TIMING, false),
    style: undefined,
    onLayout: undefined
  }
}

// The band crosses the words left to right: the gradient is three words wide and slides one way.
const SHIMMER: Keyframe[] = [{ backgroundPosition: '100% 0' }, { backgroundPosition: '0% 0' }]
const SHIMMER_TIMING: KeyframeAnimationOptions = { duration: 2000, easing: 'linear' }

/** Live-work words with a soft band of light sweeping through them, as ChatGPT's "Thinking…" does.
 *  Spread `style` on the Text and pass it `ref`. Reduce Motion holds the words still. */
export function useWorkingShimmer(
  shimmering: boolean,
  base: string,
  peak: string
): WorkingMotion<TextStyle> {
  const reducedMotion = useReduceMotion()
  const active = shimmering && !reducedMotion
  const ref = useElementLoop(active, SHIMMER, SHIMMER_TIMING)
  const style = useMemo(
    () =>
      active
        ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: react-native-web passes these through as CSS; the page is the only caller of this file.
          ({
            color: 'transparent',
            backgroundImage: `linear-gradient(90deg, ${base} 0%, ${base} 40%, ${peak} 50%, ${base} 60%, ${base} 100%)`,
            backgroundSize: '300% 100%',
            backgroundPosition: '100% 0',
            WebkitBackgroundClip: 'text',
            backgroundClip: 'text'
          } as unknown as TextStyle)
        : undefined,
    [active, base, peak]
  )
  return { ref, style }
}
