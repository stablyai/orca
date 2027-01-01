// The lens as numbers: where it is, how wide, and how far it has lifted off the bar. Stepped by hand,
// not by WAAPI: WebKit drops a filtered element's children once they are animated on the compositor.

type Spring = { value: number; speed: number; target: number }

export type LensPose = { x: number; width: number; lift: number; speed: number }

const spring = (value: number): Spring => ({ value, speed: 0, target: value })

function step(s: Spring, seconds: number, omega: number, zeta: number): void {
  // Small steps keep the stiffest spring stable through a dropped frame.
  const parts = Math.ceil(seconds / 0.004)
  const dt = seconds / parts
  for (let i = 0; i < parts; i++) {
    s.speed += (-2 * zeta * omega * s.speed - omega * omega * (s.value - s.target)) * dt
    s.value += s.speed * dt
  }
}

const settled = (s: Spring, within: number) =>
  Math.abs(s.value - s.target) < within && Math.abs(s.speed) < within * 20

const GLIDE = { omega: 20, zeta: 0.84 } as const
// Under a finger it only trails a little.
const FOLLOW = { omega: 46, zeta: 1 } as const
const LIFT = { omega: 26, zeta: 0.72 } as const
const SET_DOWN = { omega: 19, zeta: 0.95 } as const
// To a finger that came down on another item: quick, and just short of a bounce.
const REACH = { omega: 28, zeta: 0.9 } as const
const ARRIVED_PX = 6
/** A passing glide sets the lens down once this close to its item. */
const LANDING_PX = 14

export function createLensMotion() {
  const x = spring(0)
  const width = spring(0)
  const lift = spring(0)
  let held = false
  let arriving = false
  return {
    pose: (): LensPose => ({
      x: x.value,
      width: width.value,
      lift: Math.max(lift.value, 0),
      speed: x.speed
    }),
    place(at: { x: number; width: number }): void {
      Object.assign(x, spring(at.x))
      Object.assign(width, spring(at.width))
      Object.assign(lift, spring(0))
      held = false
    },
    /** Glides to an item, lifted on the way. */
    glide(to: { x: number; width: number }): void {
      held = false
      if (Math.abs(x.value - to.x) > LANDING_PX) {
        lift.target = 1
      }
      x.target = to.x
      width.target = to.width
    },
    hold(to: { x: number; width: number }): void {
      if (!held) {
        // Touched away from the pill, it glides over before it starts trailing the finger.
        arriving = Math.abs(x.value - to.x) > LANDING_PX
      }
      held = true
      lift.target = 1
      x.target = to.x
      width.target = to.width
    },
    release(): void {
      held = false
    },
    /** Moves everything on by `seconds`; false once it rests. */
    advance(seconds: number): boolean {
      if (arriving && Math.abs(x.value - x.target) < ARRIVED_PX) {
        arriving = false
      }
      const glide = held && !arriving ? FOLLOW : held ? REACH : GLIDE
      step(x, seconds, glide.omega, glide.zeta)
      step(width, seconds, GLIDE.omega, 1)
      if (!held && Math.abs(x.value - x.target) < LANDING_PX) {
        lift.target = 0
      }
      const rise = lift.target === 1 ? LIFT : SET_DOWN
      step(lift, seconds, rise.omega, rise.zeta)
      const resting = !held && settled(x, 0.1) && settled(width, 0.1) && settled(lift, 0.004)
      if (resting) {
        this.place({ x: x.target, width: width.target })
      }
      return !resting && !(held && settled(x, 0.1) && settled(width, 0.1) && settled(lift, 0.004))
    }
  }
}
