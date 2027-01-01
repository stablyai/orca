// A spring as a CSS `linear()` easing, so a page can hand a release to the compositor: WAAPI has
// no spring. Same { duration, dampingRatio } or { stiffness, damping, mass } spring as Reanimated 4
// runs natively: `duration` is perceptual, the spring settles at 1.5x it, so one spec moves alike on
// both.

export type SpringSpec = {
  /** Release speed in progress per second (finger speed over the distance left). */
  velocity?: number
  overshootClamping?: boolean
  /** Settled once the energy left is this fraction of the start's; Reanimated's own default without it. */
  energyThreshold?: number
} & (
  | {
      /** Reanimated's perceptual duration in ms; the motion settles at 1.5x it. */
      duration: number
      dampingRatio: number
    }
  | { stiffness: number; damping: number; mass: number }
)

// Reanimated's defaults.
const ENERGY_THRESHOLD = 6e-9
const PERCEPTUAL_COEFFICIENT = 1.5
const STEP_S = 1 / 120
// A first sample this soon makes the first segment's slope the release velocity.
const FIRST_STEP_S = 0.001
const MAX_S = 3

/** Displacement from the target starts at -1 with the release velocity; ω is the natural frequency. */
function springMotion(omega: number, zeta: number, v0: number) {
  if (zeta >= 1) {
    const b = v0 - omega
    return (t: number) => {
      const decay = Math.exp(-omega * t)
      return { y: (-1 + b * t) * decay, v: (b - omega * (-1 + b * t)) * decay }
    }
  }
  const damped = omega * Math.sqrt(1 - zeta * zeta)
  const b = (v0 - zeta * omega) / damped
  return (t: number) => {
    const decay = Math.exp(-zeta * omega * t)
    const cos = Math.cos(damped * t)
    const sin = Math.sin(damped * t)
    const y = -cos + b * sin
    return { y: decay * y, v: decay * (-zeta * omega * y + damped * (sin + b * cos)) }
  }
}

// Reanimated's calculateNewStiffnessToMatchDuration, solved for ω instead of stiffness (mass cancels).
function omegaForDuration(durationMs: number, zeta: number, v0: number, threshold: number): number {
  const settle = (durationMs * PERCEPTUAL_COEFFICIENT) / 1000
  const energyLeft = (omega: number) => {
    const w = omega * zeta
    const grow = v0 - w
    const decay = Math.exp(-w * settle)
    const x = (-1 + grow * settle) * decay
    const v = -w * x + grow * decay
    return (omega * omega * x * x + v * v) / (omega * omega + v0 * v0)
  }
  let low = 0.1
  let high = 500
  for (let i = 0; i < 60; i++) {
    const mid = Math.sqrt(low * high)
    if (energyLeft(mid) > threshold) {
      low = mid
    } else {
      high = mid
    }
  }
  return high
}

export function springLinearEasing(spec: SpringSpec): { easing: string; duration: number } {
  const v0 = spec.velocity ?? 0
  const threshold = spec.energyThreshold ?? ENERGY_THRESHOLD
  const physical = 'stiffness' in spec
  const ratio = physical
    ? spec.damping / (2 * Math.sqrt(spec.stiffness * spec.mass))
    : spec.dampingRatio
  const zeta = Math.min(Math.max(ratio, 0.05), 1)
  const omega = physical
    ? Math.sqrt(spec.stiffness / spec.mass)
    : omegaForDuration(Math.max(spec.duration, 1), zeta, v0, threshold)
  const at = springMotion(omega, zeta, v0)
  const startEnergy = omega * omega + v0 * v0

  const samples: [number, number][] = [[0, 0]]
  for (let t = FIRST_STEP_S; t < MAX_S; t = t === FIRST_STEP_S ? STEP_S : t + STEP_S) {
    const { y, v } = at(t)
    if (spec.overshootClamping === true && y >= 0) {
      samples.push([t, 1])
      break
    }
    samples.push([t, 1 + y])
    if ((omega * omega * y * y + v * v) / startEnergy <= threshold) {
      break
    }
  }
  // The last sample lands exactly on the target.
  const total = samples.pop()?.[0] ?? FIRST_STEP_S
  samples.push([total, 1])
  const points = samples.map(
    ([t, progress]) => `${round(progress, 5)} ${round((t / total) * 100, 2)}%`
  )
  return { easing: `linear(${points.join(', ')})`, duration: Math.round(total * 1000) }
}

function round(value: number, digits: number): number {
  const scale = 10 ** digits
  return Math.round(value * scale) / scale
}
