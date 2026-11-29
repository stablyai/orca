import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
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

export type PageMotionFrame = { transform?: string; opacity?: number | string }
export type PageMotionTiming = { duration: number; easing: string }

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

function frameOf(state: MotionState, reduceMotion: boolean): PageMotionFrame {
  const frame: PageMotionFrame = { opacity: state.opacity ?? 1 }
  if (!reduceMotion) {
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
  const [node, setNode] = useState<HTMLElement | null>(null)
  const ref = useCallback((next: unknown) => setNode(next instanceof HTMLElement ? next : null), [])
  const drawn = useRef(state)
  const currentSpec = useEffectEvent(() => spec)
  const { opacity = 1, translateX = 0, translateY = 0, scale = 1 } = state
  useLayoutEffect(() => {
    const previous = drawn.current
    const next = { opacity, translateX, translateY, scale }
    drawn.current = next
    if (node === null || sameState(previous, next)) {
      return undefined
    }
    const fadeMs = opacity === 0 ? REDUCED_MOTION_DISMISS_FADE_MS : REDUCED_MOTION_FADE_MS
    const { stop } = runPageMotion(node, {
      from: frameOf(previous, reduceMotion),
      to: frameOf(next, reduceMotion),
      timing: pageMotionTiming(reduceMotion ? { duration: fadeMs, curve: EASE_OUT } : currentSpec())
    })
    return stop
  }, [node, opacity, translateX, translateY, scale, reduceMotion])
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
