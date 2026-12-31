import { useCallback, useLayoutEffect, useRef } from 'react'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion.web'
import { springLinearEasing } from './spring-linear-easing'
import {
  cubicBezierCss,
  EASE_OUT,
  EASE_OUT_CSS,
  REDUCED_MOTION_DISMISS_FADE_MS,
  REDUCED_MOTION_FADE_MS
} from './sheet-motion-values'
import type { MotionSpec, MotionState } from './page-motion'

// Fixed-duration page motion on the compositor (WAAPI on transform/opacity), so a render, a
// Markdown parse or an RPC decode on the page's one thread cannot stall it.

type PageMotionFrame = { transform?: string; opacity?: number | string }
export type PageMotionTiming = { duration: number; easing: string; delay?: number }

/** Where an interrupted motion stopped, for the next one to start from. */
const stoppedAt = new WeakMap<HTMLElement, PageMotionFrame>()
const running = new WeakMap<HTMLElement, Animation>()
const FRAME_KEYS = ['transform', 'opacity'] as const

export function pageMotionTiming(spec: MotionSpec): PageMotionTiming {
  if ('curve' in spec) {
    return { duration: spec.duration, easing: cubicBezierCss(spec.curve) }
  }
  const spring = springLinearEasing(spec.spring)
  // Older WebKit (before 17.2) has no linear(); a spring there eases out over its settle time.
  return CSS.supports('animation-timing-function', 'linear(0, 1)')
    ? spring
    : { duration: spring.duration, easing: EASE_OUT_CSS }
}

function liveFrame(node: HTMLElement, keys: readonly (keyof PageMotionFrame)[]): PageMotionFrame {
  const style = getComputedStyle(node)
  return Object.fromEntries(keys.map((key) => [key, style[key]]))
}

/**
 * Animates `node` to `to` from wherever it is: a motion still running on it, else where the last
 * one was stopped, else `from`, else its current style. Returns the running animation (to pause
 * or await) and its stop, which hands the live position to the next motion.
 */
export function runPageMotion(
  node: HTMLElement,
  args: {
    to: PageMotionFrame
    from?: PageMotionFrame
    /** A curve or a sampled spring; `pageMotionTiming` turns a MotionSpec into one. */
    timing: PageMotionTiming
    onSettled?: () => void
  }
): { animation: Animation; stop: () => void } {
  const keys = FRAME_KEYS.filter((key) => args.to[key] !== undefined)
  const inFlight = running.get(node)
  let start: PageMotionFrame
  if (inFlight !== undefined && inFlight.playState !== 'finished') {
    start = liveFrame(node, keys)
    inFlight.cancel()
  } else {
    start = stoppedAt.get(node) ?? args.from ?? liveFrame(node, keys)
  }
  stoppedAt.delete(node)
  const animation = node.animate([start, args.to], { ...args.timing, fill: 'both' })
  running.set(node, animation)
  if (args.onSettled) {
    animation.onfinish = args.onSettled
  }
  const stop = () => {
    if (running.get(node) === animation) {
      running.delete(node)
      // Only an interrupted motion hands its position on; a finished one rests where it should.
      if (animation.playState !== 'finished') {
        stoppedAt.set(node, liveFrame(node, keys))
      }
    }
    animation.cancel()
  }
  return { animation, stop }
}

/** A finger takes `node` over: drop any motion on it, and where an earlier one stopped. */
export function takeOverPageMotion(node: HTMLElement): void {
  running.get(node)?.cancel()
  running.delete(node)
  stoppedAt.delete(node)
}

// Only what the caller moves: an opacity that runs from 1 to 1 still takes the blur off glass inside.
function frameOf(state: MotionState, moved: MotionState, reduceMotion: boolean): PageMotionFrame {
  const frame: PageMotionFrame = {}
  if (moved.opacity !== undefined) {
    frame.opacity = state.opacity ?? 1
  }
  if (!reduceMotion && (moved.translateX ?? moved.translateY ?? moved.scale) !== undefined) {
    frame.transform = `translateX(${state.translateX ?? 0}px) translateY(${state.translateY ?? 0}px) scale(${state.scale ?? 1})`
  }
  return frame
}

/**
 * Eases an element between states on the compositor: each new state starts from the live value,
 * so a reversal mid-way never jumps. Reduce Motion keeps only the fade (200 ms, 150 ms out) and
 * moves or scales at once.
 * Spread `style` and pass `ref` to the Animated/RN view.
 */
export function useMotionState(
  state: MotionState,
  spec: MotionSpec
): { ref: (node: unknown) => void; style: MotionStyle } {
  const reduceMotion = useReduceMotion()
  // A ref, not state: the commit that mounts the element must see it, or a state that changes as
  // the element mounts (a menu shown once placed) would land without its motion.
  const nodeRef = useRef<HTMLElement | null>(null)
  const ref = useCallback((next: unknown) => {
    nodeRef.current = next instanceof HTMLElement ? next : null
  }, [])
  // What the element shows (its inline style, or where its motion is heading), and which element.
  const drawn = useRef<{ node: HTMLElement | null; state: MotionState }>({ node: null, state })
  const running = useRef<(() => void) | null>(null)
  const { opacity = 1, translateX = 0, translateY = 0, scale = 1 } = state
  const next = { opacity, translateX, translateY, scale }
  // Every commit: an element that just mounted is drawn at rest by its inline style.
  useLayoutEffect(() => {
    const node = nodeRef.current
    const previous = drawn.current
    drawn.current = { node, state: next }
    if (node === null || node !== previous.node || sameState(previous.state, next)) {
      return
    }
    const fadeMs = opacity === 0 ? REDUCED_MOTION_DISMISS_FADE_MS : REDUCED_MOTION_FADE_MS
    // Hidden before and after: nothing to watch, so the next entrance starts from the new state.
    const hidden = (previous.state.opacity ?? 1) === 0 && opacity === 0
    const motion = runPageMotion(node, {
      from: frameOf(previous.state, state, reduceMotion),
      to: frameOf(next, state, reduceMotion),
      timing: hidden
        ? { duration: 0, easing: 'linear' }
        : pageMotionTiming(reduceMotion ? { duration: fadeMs, curve: EASE_OUT } : spec),
      // The inline style already holds the end state, so a finished motion lets go of its layer
      // (a transcript can hold hundreds of faded-in images).
      onSettled: () => {
        motion.stop()
        if (running.current === motion.stop) {
          running.current = null
        }
      }
    })
    running.current = motion.stop
  })
  useLayoutEffect(() => () => running.current?.(), [])
  return {
    ref,
    style: {
      opacity,
      transform: [{ translateX }, { translateY }, { scale }]
    }
  }
}

type MotionStyle = {
  opacity: number
  transform: ({ translateX: number } | { translateY: number } | { scale: number })[]
}

function sameState(a: MotionState, b: MotionState): boolean {
  return (
    (a.opacity ?? 1) === (b.opacity ?? 1) &&
    (a.translateX ?? 0) === (b.translateX ?? 0) &&
    (a.translateY ?? 0) === (b.translateY ?? 0) &&
    (a.scale ?? 1) === (b.scale ?? 1)
  )
}
