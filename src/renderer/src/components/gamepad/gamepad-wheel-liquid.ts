import { clamp } from '#shared/numbers/clamp'

export type WheelPhase = 'choosing' | 'loaded' | 'sent' | 'dismissed'

/** From the middle of the wheel, in pixels. */
type Point = { x: number; y: number }
type Pill = Point & { width: number }
/** The same, as a direction and a distance: liquid runs round the disc, not across it. */
type Polar = { angle: number; reach: number }

export const DISC_RADIUS = 104
const PILL_HEIGHT = 36
const ORBIT = 124
/** Pills straight above and below are as wide as they are centered, so they need more room. */
const POLE_ORBIT = 142

const SWELL = 15
const REST_SWELL = 8
const LEAN_DEAD_ZONE = 0.12
/** How near a loaded command comes, close enough for a short neck. */
const LOADED_REACH = 130
/** How far a loaded command gives way to the stick before it lets go. */
const TUG = 9
const STAGGER_MS = 16
const STEP_SECONDS = 0.004
/** Further round than this, the drop runs along the rim before it rises to its command. */
const RUN_ANGLE = 0.3
const STRAND_BEADS = 28

type Feel = { stiffness: number; damping: number }
const FLOW: Feel = { stiffness: 280, damping: 23 }
const TAIL: Feel = { stiffness: 170, damping: 18 }
const JELLY: Feel = { stiffness: 330, damping: 13 }
const SURFACE: Feel = { stiffness: 330, damping: 11 }
const SPREAD: Feel = { stiffness: 260, damping: 17 }

/** `seconds` is null when the person asked for less motion: everything is in place at once. */
type Elapsed = number | null

function createSpring(value: number) {
  let speed = 0
  return {
    at: () => value,
    set: (next: number): void => {
      value = next
      speed = 0
    },
    pull: (target: number, { stiffness, damping }: Feel, seconds: Elapsed): void => {
      if (seconds === null) {
        value = target
        speed = 0
        return
      }
      for (let left = seconds; left > 0; left -= STEP_SECONDS) {
        const step = Math.min(left, STEP_SECONDS)
        speed += ((target - value) * stiffness - speed * damping) * step
        value += speed * step
      }
    }
  }
}

type Spring = ReturnType<typeof createSpring>

function onCircle(angle: number, radius: number): Point {
  return { x: Math.sin(angle) * radius, y: -Math.cos(angle) * radius }
}

function angleOf({ x, y }: Point): number {
  return Math.atan2(x, -y)
}

/** The shorter way round from one angle to another. */
function turn(from: number, to: number): number {
  return Math.atan2(Math.sin(to - from), Math.cos(to - from))
}

function turnTo(spring: Spring, angle: number, feel: Feel, seconds: Elapsed): void {
  spring.pull(spring.at() + turn(spring.at(), angle), feel, seconds)
}

/** Where a pill is attached to its orbit, and which way it grows from there. */
export function pillAnchor(sector: number, sectorCount: number): Point & { side: -1 | 0 | 1 } {
  const angle = (sector * 2 * Math.PI) / sectorCount
  const across = Math.sin(angle)
  const side = Math.abs(across) < 0.1 ? 0 : across > 0 ? 1 : -1
  return { ...onCircle(angle, side === 0 ? POLE_ORBIT : ORBIT), side }
}

/** The point of a pill's center line nearest the disc; liquid meets it there. */
function nearEnd({ x, y, width }: Pill): Point {
  const half = Math.max(0, (width - PILL_HEIGHT) / 2)
  return { x: clamp(0, x - half, x + half), y }
}

function surfaceRadius(angle: number, lean: Point): number {
  const away = turn(angleOf(lean), angle)
  // What swells out on one side is drawn in from the rest, and the whole disc stretches that way.
  const shape = Math.exp(-(away * away) / 0.6) - 0.16 + 0.2 * Math.cos(2 * away)
  return DISC_RADIUS + Math.hypot(lean.x, lean.y) * shape
}

function surfacePath(from: number, to: number, points: number, lean: Point): string {
  const path: string[] = []
  for (let index = 0; index <= points; index += 1) {
    const angle = from + ((to - from) * index) / points
    const { x, y } = onCircle(angle, surfaceRadius(angle, lean))
    path.push(`${x.toFixed(2)} ${y.toFixed(2)}`)
  }
  return `M ${path.join(' L ')}`
}

/** Liquid drawn out between two places: the further apart they are, the thinner its waist. */
function strandBetween(
  from: Polar & { radius: number },
  to: Polar & { radius: number },
  size: number
): string {
  const angle = turn(from.angle, to.angle)
  const length = Math.hypot(to.reach - from.reach, (angle * (from.reach + to.reach)) / 2)
  const beads = Array.from({ length: STRAND_BEADS }, (_, index) => {
    const along = (index + 1) / STRAND_BEADS
    const waist = Math.sin(Math.PI * along) * Math.min(0.62, length / 190)
    const { x, y } = onCircle(
      from.angle + angle * along,
      from.reach + (to.reach - from.reach) * along
    )
    const r = Math.max(0, size * (from.radius + (to.radius - from.radius) * along) * (1 - waist))
    return `M ${x - r} ${y} a ${r} ${r} 0 1 0 ${2 * r} 0 a ${r} ${r} 0 1 0 ${-2 * r} 0`
  })
  return beads.join(' ')
}

export type WheelFrame = {
  disc: string
  /** The wet edge that follows the stick; empty while nothing is aimed at. */
  edge: string
  drop: Pill & { height: number }
  /** The pill that the drop has filled. */
  filled: number | null
  strand: string
  /** How far each pill is from its resting place, how visible it is, and how the drop has shaped it. */
  pills: readonly (Point & { opacity: number; scale: Point })[]
}

const UNSHAPED: Point = { x: 1, y: 1 }

/** A disc of liquid: it leans after the stick, and a drop of it runs to the command that is aimed at. */
export function createWheelLiquid() {
  const lean = { x: createSpring(0), y: createSpring(0) }
  const tug = { x: createSpring(0), y: createSpring(0) }
  const drop = {
    angle: createSpring(0),
    reach: createSpring(0),
    width: createSpring(PILL_HEIGHT),
    size: createSpring(0)
  }
  /** What the drop leaves behind; it holds on, then snaps after it. */
  const tail = { angle: createSpring(0), reach: createSpring(0), radius: createSpring(0) }
  const spread: Spring[] = []
  const load = createSpring(0)
  let age = 0

  const spreadPills = (pills: readonly Pill[], slot: number | null, seconds: Elapsed): Point[] =>
    pills.map((pill, index) => {
      const spring = (spread[index] ??= createSpring(0))
      if (seconds === null || age * 1000 >= index * STAGGER_MS) {
        spring.pull(1, SPREAD, seconds)
      }
      const scale = 0.5 + 0.5 * spring.at()
      const place = { x: pill.x * (scale - 1), y: pill.y * (scale - 1) }
      if (index !== slot) {
        return place
      }
      const end = nearEnd(pill)
      const pull = (Math.hypot(end.x, end.y) - LOADED_REACH) * load.at()
      const inward = onCircle(angleOf(end), pull)
      return { x: place.x - inward.x + tug.x.at(), y: place.y - inward.y + tug.y.at() }
    })

  const leanTo = (stick: Point, chosen: Pill | null, phase: WheelPhase, seconds: Elapsed): void => {
    const pushed = Math.hypot(stick.x, stick.y) > LEAN_DEAD_ZONE ? stick : { x: 0, y: 0 }
    const holds = phase === 'loaded' && seconds !== null
    tug.x.pull(holds ? pushed.x * TUG : 0, JELLY, seconds)
    tug.y.pull(holds ? pushed.y * TUG : 0, JELLY, seconds)
    // A sent drop passes its push on to the far side.
    const swell = phase === 'sent' ? -SWELL : REST_SWELL
    const rest = chosen ? onCircle(angleOf(nearEnd(chosen)), swell) : { x: 0, y: 0 }
    const aims = phase === 'choosing' && pushed === stick
    const follow = aims ? SWELL : phase === 'loaded' ? SWELL / 2 : 0
    lean.x.pull((aims ? 0 : rest.x) + pushed.x * follow, SURFACE, seconds)
    lean.y.pull((aims ? 0 : rest.y) + pushed.y * follow, SURFACE, seconds)
  }

  const runDrop = (chosen: Pill | null, phase: WheelPhase, seconds: Elapsed): void => {
    const drains = chosen === null || phase === 'sent'
    if (chosen && drop.size.at() < 0.02 && phase !== 'sent') {
      drop.angle.set(angleOf(nearEnd(chosen)))
      drop.reach.set(DISC_RADIUS - PILL_HEIGHT / 2)
      drop.width.set(PILL_HEIGHT)
      tail.angle.set(drop.angle.at())
      tail.reach.set(drop.reach.at())
    }
    const target = chosen && !drains ? angleOf(chosen) : drop.angle.at()
    const runs = seconds !== null && Math.abs(turn(drop.angle.at(), target)) > RUN_ANGLE
    const arrives = chosen !== null && !drains && !runs
    const rim = surfaceRadius(drop.angle.at(), { x: lean.x.at(), y: lean.y.at() })
    turnTo(drop.angle, target, FLOW, seconds)
    drop.reach.pull(
      arrives ? Math.hypot(chosen.x, chosen.y) : drains ? DISC_RADIUS - PILL_HEIGHT : rim,
      FLOW,
      seconds
    )
    drop.width.pull(arrives ? chosen.width : PILL_HEIGHT, arrives ? JELLY : FLOW, seconds)
    drop.size.pull(drains ? 0 : 1, FLOW, seconds)
  }

  const pullStrand = (chosen: Pill | null, phase: WheelPhase, seconds: Elapsed) => {
    const size = Math.max(0, drop.size.at())
    const end = chosen && phase === 'loaded' ? nearEnd(chosen) : null
    const from: Polar = end
      ? { angle: angleOf(end), reach: Math.hypot(end.x, end.y) }
      : { angle: drop.angle.at(), reach: drop.reach.at() }
    // Once loaded, it stays as a neck that rises from under the disc.
    turnTo(tail.angle, from.angle, end ? FLOW : TAIL, seconds)
    tail.reach.pull(end ? DISC_RADIUS - 11 : from.reach, end ? FLOW : TAIL, seconds)
    tail.radius.pull(end ? 19 : 12, FLOW, seconds)
    return strandBetween(
      { ...from, radius: end ? 12 : 16 },
      { angle: tail.angle.at(), reach: tail.reach.at(), radius: tail.radius.at() },
      size
    )
  }

  return {
    step: (
      {
        stick,
        pills,
        slot,
        phase
      }: { stick: Point; pills: readonly Pill[]; slot: number | null; phase: WheelPhase },
      seconds: Elapsed
    ): WheelFrame => {
      age += seconds ?? 0
      load.pull(phase === 'loaded' ? 1 : 0, JELLY, seconds)
      const resting = slot === null ? undefined : pills[slot]
      leanTo(stick, resting ?? null, phase, seconds)
      const offsets = spreadPills(pills, slot, seconds)
      const offset = slot === null ? undefined : offsets[slot]
      const chosen =
        resting && offset
          ? { x: resting.x + offset.x, y: resting.y + offset.y, width: resting.width }
          : null
      runDrop(chosen, phase, seconds)
      const strand = pullStrand(chosen, phase, seconds)

      const surface = { x: lean.x.at(), y: lean.y.at() }
      const edgeAngle = angleOf(surface)
      const edgeHalf = 0.36 * Math.min(1, Math.hypot(surface.x, surface.y) / REST_SWELL)
      const size = Math.max(0, drop.size.at())
      const at = onCircle(drop.angle.at(), drop.reach.at())
      const width = drop.width.at() * size
      const filled =
        chosen !== null &&
        Math.hypot(chosen.x - at.x, chosen.y - at.y) < PILL_HEIGHT / 2 &&
        width > chosen.width * 0.72
      // Jelly keeps its volume: wider is flatter.
      const stretch = chosen ? clamp(drop.width.at() / chosen.width - 1, -0.22, 0.22) : 0
      const height = PILL_HEIGHT * size * (1 - stretch * 0.6)
      return {
        disc: `${surfacePath(0, 2 * Math.PI, 72, surface)} Z`,
        edge:
          edgeHalf > 0.04 && (chosen || phase === 'choosing')
            ? surfacePath(edgeAngle - edgeHalf, edgeAngle + edgeHalf, 14, surface)
            : '',
        drop: { ...at, width, height },
        filled: filled ? slot : null,
        strand,
        pills: offsets.map((place, index) => ({
          ...place,
          opacity: clamp(spread[index]?.at() ?? 0, 0, 1),
          scale:
            filled && index === slot
              ? { x: width / chosen.width, y: height / PILL_HEIGHT }
              : UNSHAPED
        }))
      }
    }
  }
}
