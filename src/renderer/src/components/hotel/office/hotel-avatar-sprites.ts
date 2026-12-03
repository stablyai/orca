// The residents' original pixel art and the indicators above them; each resident's looks derive
// from its identity, so it keeps the same face across arrivals, reopening and restarts.
import { hashString } from '../model/hotel-office-layout'
import { context2d, glyph, makeCanvas, rect, shade } from './hotel-pixels'
import { cachedSprite, HOTEL_COLORS, HOTEL_STATE_COLORS, type Sprite } from './hotel-sprites'

// ── Residents ─────────────────────────────────────────────────────────────────────────────────

const SKINS = ['#f6d3b3', '#eab88f', '#c98d63', '#9a6544', '#6e4630']
const HAIRS = ['#2b211c', '#5a3b26', '#a8683a', '#e2c26f', '#c9c9cf', '#c2504a', '#3d4f8f']
const SHIRTS = [
  '#e66b5b',
  '#5bb0e6',
  '#f0c64f',
  '#7bd88f',
  '#b49acf',
  '#ef9a6b',
  '#4fc2b4',
  '#f08fb0',
  '#7a86d6'
]
const PANTS = ['#30364f', '#4b3a2e', '#3b4f63', '#5b5f6e']

export type HotelLook = {
  skin: string
  hair: string
  hairStyle: number
  shirt: string
  pants: string
  /** Bots wear their bot's color and an antenna. */
  bot?: string
  small: boolean
}

export function lookFor(key: string, botColor: string | undefined, small: boolean): HotelLook {
  const hash = hashString(key)
  return {
    skin: SKINS[hash % SKINS.length],
    hair: HAIRS[(hash >>> 3) % HAIRS.length],
    hairStyle: (hash >>> 7) % 5,
    shirt: botColor ?? SHIRTS[(hash >>> 11) % SHIRTS.length],
    pants: PANTS[(hash >>> 15) % PANTS.length],
    ...(botColor ? { bot: botColor } : {}),
    small
  }
}

export type HotelPose =
  | 'sit'
  | 'type-a'
  | 'type-b'
  | 'raise'
  | 'stand'
  | 'walk-a'
  | 'walk-b'
  | 'sip'
  | 'lounge'

export const AVATAR_W = 18
export const AVATAR_H = 34

/** A resident, front-facing; anchor is the floor point under their feet (or seat). */
export function avatarSprite(look: HotelLook, pose: HotelPose, faded: boolean): Sprite {
  const key = `av:${look.skin}${look.hair}${look.hairStyle}${look.shirt}${look.pants}${look.bot ?? ''}${look.small ? 's' : ''}:${pose}:${faded ? 'f' : ''}`
  return cachedSprite(key, () => {
    const canvas = makeCanvas(AVATAR_W, AVATAR_H)
    const ctx = context2d(canvas)
    drawAvatar(ctx, look, pose)
    if (faded) {
      // Unknown residents are drained of color: their state cannot be read.
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height)
      const data = image.data
      for (let i = 0; i < data.length; i += 4) {
        const gray = Math.round(data[i] * 0.3 + data[i + 1] * 0.55 + data[i + 2] * 0.15)
        const lifted = Math.round(gray * 0.8 + 40)
        data[i] = lifted
        data[i + 1] = lifted
        data[i + 2] = Math.min(255, lifted + 8)
      }
      ctx.putImageData(image, 0, 0)
    }
    return { canvas, ox: 9, oy: AVATAR_H - 1 }
  })
}

function drawAvatar(ctx: CanvasRenderingContext2D, look: HotelLook, pose: HotelPose): void {
  const o = HOTEL_COLORS.outline
  const seated =
    pose === 'sit' ||
    pose === 'type-a' ||
    pose === 'type-b' ||
    pose === 'raise' ||
    pose === 'lounge'
  const bodyRows = look.small ? 5 : 7
  const legRows = look.small ? 4 : 6
  // Vertical layout from the feet up.
  const feet = AVATAR_H - 1
  const legTop = feet - (seated ? 3 : legRows + 1)
  const bodyTop = legTop - bodyRows
  const headTop = bodyTop - 9
  const x0 = 5
  // Legs: seated residents show bent knees only; walkers alternate.
  if (seated) {
    rect(ctx, x0, legTop, 8, 3, o)
    rect(ctx, x0 + 1, legTop, 6, 2, look.pants)
  } else {
    const swing = pose === 'walk-a' ? -1 : pose === 'walk-b' ? 1 : 0
    rect(ctx, x0, legTop, 4, legRows + 1, o)
    rect(ctx, x0 + 4, legTop, 4, legRows + 1, o)
    rect(ctx, x0 + 1, legTop, 2, legRows - 1 + swing, look.pants)
    rect(ctx, x0 + 5, legTop, 2, legRows - 1 - swing, look.pants)
    rect(ctx, x0 + 1, legTop + legRows - 1 + swing, 2, 1, '#2a2530')
    rect(ctx, x0 + 5, legTop + legRows - 1 - swing, 2, 1, '#2a2530')
  }
  // Body and arms.
  rect(ctx, x0 - 1, bodyTop - 1, 10, bodyRows + 2, o)
  rect(ctx, x0, bodyTop, 8, bodyRows, look.shirt)
  rect(ctx, x0, bodyTop, 8, 1, shade(look.shirt, 0.25))
  rect(ctx, x0 + 3, bodyTop, 2, 2, shade(look.shirt, -0.25))
  const armTop = bodyTop
  const armLen = bodyRows - 1
  // Left arm (viewer's left) stays down.
  rect(ctx, x0 - 3, armTop - 1, 3, armLen + 2, o)
  rect(ctx, x0 - 2, armTop, 1, armLen - 1, look.shirt)
  const typingLift = pose === 'type-a' ? 1 : 0
  rect(ctx, x0 - 2, armTop + armLen - 1 - typingLift, 1, 1, look.skin)
  if (pose === 'raise') {
    // Hand up: needs you.
    rect(ctx, x0 + 8, headTop - 3, 3, armLen + 4 + (bodyTop - headTop), o)
    rect(ctx, x0 + 9, headTop - 1, 1, 2, look.skin)
    rect(ctx, x0 + 9, headTop + 1, 1, bodyTop - headTop + 1, look.shirt)
  } else {
    rect(ctx, x0 + 8, armTop - 1, 3, armLen + 2, o)
    rect(ctx, x0 + 9, armTop, 1, armLen - 1, look.shirt)
    const lift = pose === 'type-b' ? 1 : 0
    rect(ctx, x0 + 9, armTop + armLen - 1 - lift, 1, 1, look.skin)
    if (pose === 'sip') {
      rect(ctx, x0 + 10, armTop + armLen - 4, 3, 4, o)
      rect(ctx, x0 + 10, armTop + armLen - 3, 2, 2, '#ffffff')
    }
  }
  // Head.
  rect(ctx, x0 - 1, headTop - 1, 10, 10, o)
  rect(ctx, x0, headTop, 8, 8, look.skin)
  rect(ctx, x0 + 2, headTop + 4, 1, 2, o)
  rect(ctx, x0 + 5, headTop + 4, 1, 2, o)
  rect(ctx, x0 + 1, headTop + 6, 1, 1, shade(look.skin, -0.12))
  rect(ctx, x0 + 6, headTop + 6, 1, 1, shade(look.skin, -0.12))
  drawHair(ctx, look, x0, headTop)
  if (look.bot) {
    rect(ctx, x0 + 3, headTop - 5, 2, 4, o)
    rect(ctx, x0 + 2, headTop - 7, 4, 3, o)
    rect(ctx, x0 + 3, headTop - 6, 2, 2, look.bot)
    rect(ctx, x0 + 3, headTop - 6, 1, 1, shade(look.bot, 0.5))
  }
}

function drawHair(
  ctx: CanvasRenderingContext2D,
  look: HotelLook,
  x0: number,
  headTop: number
): void {
  const hair = look.hair
  const light = shade(hair, 0.2)
  switch (look.hairStyle) {
    case 0: // short crop
      rect(ctx, x0, headTop, 8, 2, hair)
      rect(ctx, x0, headTop + 2, 1, 2, hair)
      rect(ctx, x0 + 7, headTop + 2, 1, 2, hair)
      rect(ctx, x0 + 2, headTop, 3, 1, light)
      break
    case 1: // long, past the shoulders
      rect(ctx, x0 - 1, headTop - 1, 10, 3, HOTEL_COLORS.outline)
      rect(ctx, x0, headTop, 8, 2, hair)
      rect(ctx, x0 - 1, headTop + 2, 2, 8, hair)
      rect(ctx, x0 + 7, headTop + 2, 2, 8, hair)
      rect(ctx, x0 + 1, headTop, 3, 1, light)
      break
    case 2: // spiky
      rect(ctx, x0, headTop, 8, 2, hair)
      glyph(ctx, x0, headTop - 2, ['#.#.#.#.', '########'], hair)
      rect(ctx, x0 + 3, headTop - 1, 1, 1, light)
      break
    case 3: // bun
      rect(ctx, x0, headTop, 8, 2, hair)
      rect(ctx, x0 + 2, headTop - 4, 4, 4, HOTEL_COLORS.outline)
      rect(ctx, x0 + 3, headTop - 3, 2, 3, hair)
      rect(ctx, x0, headTop + 2, 1, 3, hair)
      rect(ctx, x0 + 7, headTop + 2, 1, 3, hair)
      break
    default: // cap
      rect(ctx, x0 - 1, headTop - 2, 10, 4, HOTEL_COLORS.outline)
      rect(ctx, x0, headTop - 1, 8, 2, look.shirt === hair ? shade(hair, -0.3) : '#d84d3f')
      rect(ctx, x0 + 4, headTop + 1, 6, 1, HOTEL_COLORS.outline)
      rect(ctx, x0 + 1, headTop - 1, 2, 1, '#f08070')
      break
  }
}

// ── Indicators ────────────────────────────────────────────────────────────────────────────────

const BANG = ['.##.', '.##.', '.##.', '.##.', '....', '.##.']
const HOURGLASS = ['#####', '.###.', '..#..', '.#.#.', '#####']
const QUESTION = ['.###.', '#...#', '...#.', '..#..', '.....', '..#..']

/** The bubble above a resident: needs-you, waiting on something outside, or unknown. */
export function bubbleSprite(kind: 'needs-you' | 'waiting-external' | 'unknown'): Sprite {
  return cachedSprite(`bubble:${kind}`, () => {
    const canvas = makeCanvas(13, 14)
    const ctx = context2d(canvas)
    const fill = HOTEL_STATE_COLORS[kind]
    rect(ctx, 0, 0, 13, 11, HOTEL_COLORS.outline)
    rect(ctx, 1, 1, 11, 9, fill)
    rect(ctx, 1, 1, 11, 1, shade(fill, 0.35))
    rect(ctx, 5, 11, 3, 1, HOTEL_COLORS.outline)
    rect(ctx, 6, 12, 1, 1, HOTEL_COLORS.outline)
    rect(ctx, 6, 10, 1, 2, fill)
    const ink = kind === 'unknown' ? '#2b2f3a' : HOTEL_COLORS.outline
    if (kind === 'needs-you') {
      glyph(ctx, 4, 2, BANG, ink)
    } else if (kind === 'waiting-external') {
      glyph(ctx, 4, 3, HOURGLASS, ink)
    } else {
      glyph(ctx, 4, 2, QUESTION, ink)
    }
    return { canvas, ox: 6, oy: 13 }
  })
}

/** A letter in flight. */
export function envelopeSprite(): Sprite {
  return cachedSprite('envelope', () => {
    const canvas = makeCanvas(11, 8)
    const ctx = context2d(canvas)
    rect(ctx, 0, 0, 11, 8, HOTEL_COLORS.outline)
    rect(ctx, 1, 1, 9, 6, '#fffaf0')
    glyph(ctx, 1, 1, ['#.......#', '.#.....#.', '..#...#..', '...###...'], '#c9b48a')
    rect(ctx, 5, 4, 1, 1, '#e65b5b')
    return { canvas, ox: 5, oy: 4 }
  })
}

/** A small "zZ" for residents whose host is away. */
export function awaySprite(): Sprite {
  return cachedSprite('away', () => {
    const canvas = makeCanvas(9, 9)
    const ctx = context2d(canvas)
    glyph(
      ctx,
      0,
      0,
      ['####.....', '..#......', '.#.......', '####.....', '.....###.', '......#..', '.....###.'],
      '#c9d2e6'
    )
    return { canvas, ox: 0, oy: 8 }
  })
}
