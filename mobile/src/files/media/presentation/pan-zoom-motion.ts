// The physics behind a released image, one axis at a time. Sampled into keyframes, so the
// compositor plays it and the page can still say where the image is when a finger lands on it.

/** One axis on its way to rest: where it is `at` a time in ms, where it ends, and when. */
export type AxisMotion = { at: (ms: number) => number; to: number; ms: number }

/** How much of a drag past an edge still moves the image. */
export const EDGE_GIVE = 0.3
// Critically damped, per ms: within 1% of its target after about 280 ms.
const SPRING_RATE = 0.024
const SPRING_MS = 460
// iOS scroll deceleration (0.998 per ms) as a time constant.
const GLIDE_MS = 500
// Slower than this (px/ms), a lifted finger had stopped.
const MIN_GLIDE_SPEED = 0.05

export function springAxis(from: number, to: number, velocity = 0): AxisMotion {
  if (from === to && velocity === 0) {
    return { at: () => to, to, ms: 0 }
  }
  const away = from - to
  const push = velocity + SPRING_RATE * away
  return {
    at: (ms) => to + (away + push * ms) * Math.exp(-SPRING_RATE * ms),
    to,
    ms: SPRING_MS
  }
}

/** A lifted pan: glides to a stop, gives a little at an edge, and springs back from past one. */
export function glideAxis(from: number, velocity: number, min: number, max: number): AxisMotion {
  // Rounding leaves an image at its edge a hair past it.
  if (from < min - 0.5 || from > max + 0.5) {
    return springAxis(from, from < min ? min : max, velocity * EDGE_GIVE)
  }
  if (Math.abs(velocity) < MIN_GLIDE_SPEED) {
    return springAxis(from, from)
  }
  const reach = velocity * GLIDE_MS
  const glide = (ms: number) => from + reach * (1 - Math.exp(-ms / GLIDE_MS))
  const to = Math.min(max, Math.max(min, from + reach))
  if (to === from + reach) {
    return { at: glide, to, ms: GLIDE_MS * Math.log(Math.abs(reach) * 2) }
  }
  const hit = -GLIDE_MS * Math.log(1 - (to - from) / reach)
  const bounce = springAxis(to, to, velocity * Math.exp(-hit / GLIDE_MS) * EDGE_GIVE)
  return {
    at: (ms) => (ms < hit ? glide(ms) : bounce.at(ms - hit)),
    to,
    ms: hit + bounce.ms
  }
}

/** Keyframes for a motion of `ms`. A long glide is slow enough to be drawn from fewer. */
export function motionFrames(ms: number, transformAt: (ms: number) => string): Keyframe[] {
  const last = Math.min(90, Math.ceil(ms / 16))
  return Array.from({ length: last + 1 }, (_, index) => ({
    transform: transformAt((index / last) * ms)
  }))
}
