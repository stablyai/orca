// The Hotel's original pixel art, generated procedurally and cached: floor, walls, furniture and the
// residents themselves, whose looks derive from their identity so each keeps the same face.
import type { HotelState } from '../model/hotel-residents'
import { hashString, type HotelAmenityKind } from '../model/hotel-office-layout'
import {
  context2d,
  diamond,
  fillPoly,
  isoBox,
  makeCanvas,
  rect,
  TILE_H,
  TILE_W
} from './hotel-pixels'

export const HOTEL_COLORS = {
  void: '#151827',
  /** The keyboard cursor; the same cyan as the Hotel's focus outlines. */
  focus: '#8ff0ff',
  floorA: '#dccaa6',
  floorB: '#d2bf99',
  grout: '#b9a47f',
  wall: '#5d6a99',
  wallLight: '#7684b7',
  wallDark: '#454f78',
  trim: '#a3afe0',
  baseboard: '#2f3555',
  glass: '#9fdcf2',
  glassShine: '#d8f4ff',
  outline: '#1d1a26',
  woodTop: '#b98a5c',
  woodLeft: '#8e6442',
  woodRight: '#74512f',
  woodEdge: '#dcae7f',
  metal: '#2c3140',
  carpet: '#8a5a7a'
} as const

export const HOTEL_STATE_COLORS: Record<HotelState, string> = {
  working: '#3fb2ff',
  'needs-you': '#ffc93c',
  'waiting-external': '#a98bff',
  idle: '#6fd68c',
  unknown: '#9aa1ad'
}

const ZONE_RUGS = [
  '#7da4c6',
  '#c69a7d',
  '#8dbd8b',
  '#b49acf',
  '#cdbf78',
  '#7cc1b8',
  '#cf8898',
  '#9aa6c9'
]

export function zoneRugColor(zoneId: string): string {
  return ZONE_RUGS[hashString(zoneId) % ZONE_RUGS.length]
}

// ── Furniture ─────────────────────────────────────────────────────────────────────────────────

export type Sprite = { canvas: HTMLCanvasElement; ox: number; oy: number }

const spriteCache = new Map<string, Sprite>()

/** Build a sprite once per key; every later frame reuses the canvas. */
export function cachedSprite(key: string, build: () => Sprite): Sprite {
  let sprite = spriteCache.get(key)
  if (!sprite) {
    sprite = build()
    spriteCache.set(key, sprite)
  }
  return sprite
}

/** A desk with a laptop seen from behind; anchor is the seated resident's floor point. */
export function deskSprite(lit: 'working' | 'on' | 'off'): Sprite {
  return cachedSprite(`desk:${lit}`, () => {
    const canvas = makeCanvas(40, 36)
    const ctx = context2d(canvas)
    const ox = 20
    const oy = 12
    // Footprint centred 6px in front of the resident, 0.9 tile wide.
    isoBox(ctx, ox, oy - 3, 0.9, 0.9, 9, {
      top: HOTEL_COLORS.woodTop,
      left: HOTEL_COLORS.woodLeft,
      right: HOTEL_COLORS.woodRight,
      edge: HOTEL_COLORS.woodEdge
    })
    // The laptop lid faces the resident; we see its back and the light it throws.
    const lid = lit === 'off' ? '#3a3f4f' : '#4a5066'
    rect(ctx, ox - 5, oy - 1, 10, 7, HOTEL_COLORS.outline)
    rect(ctx, ox - 4, oy, 8, 5, lid)
    rect(
      ctx,
      ox - 1,
      oy + 2,
      2,
      1,
      lit === 'working' ? '#8ff0ff' : lit === 'on' ? '#cfd6e6' : '#5a6075'
    )
    if (lit === 'working') {
      rect(ctx, ox - 6, oy - 1, 1, 2, '#8ff0ff')
      rect(ctx, ox + 5, oy - 1, 1, 2, '#8ff0ff')
    }
    // A mug and papers so desks feel used.
    rect(ctx, ox + 7, oy + 3, 3, 3, '#f4efe6')
    rect(ctx, ox + 10, oy + 4, 1, 1, '#f4efe6')
    fillPoly(
      ctx,
      [
        [ox - 11, oy + 4],
        [ox - 7, oy + 2],
        [ox - 4, oy + 3],
        [ox - 8, oy + 5]
      ],
      '#f7f3ea'
    )
    return { canvas, ox, oy }
  })
}

/** The chair back behind a seated resident. */
export function chairSprite(): Sprite {
  return cachedSprite('chair', () => {
    const canvas = makeCanvas(18, 24)
    const ctx = context2d(canvas)
    rect(ctx, 1, 2, 16, 14, HOTEL_COLORS.outline)
    rect(ctx, 2, 3, 14, 12, '#3d4a6b')
    rect(ctx, 3, 4, 12, 3, '#55648d')
    rect(ctx, 8, 16, 2, 5, HOTEL_COLORS.metal)
    rect(ctx, 4, 21, 10, 2, HOTEL_COLORS.metal)
    return { canvas, ox: 9, oy: 22 }
  })
}

/** The furniture of one amenity, drawn at the amenity's tile (top vertex) into world space. */
export function drawAmenity(
  ctx: CanvasRenderingContext2D,
  kind: HotelAmenityKind,
  x: number,
  y: number,
  seats: number
): void {
  const hw = TILE_W / 2
  const hh = TILE_H / 2
  if (kind === 'lounge') {
    // A rug, a long sofa facing the room and a plant.
    fillPoly(
      ctx,
      diamond(x + hw * 1.5, y + hh * 0.5, TILE_W * (seats * 0.6 + 1), TILE_H * 2.4),
      '#9c6b8c'
    )
    fillPoly(
      ctx,
      diamond(x + hw * 1.5, y + hh * 0.5 + 3, TILE_W * (seats * 0.6 + 1) - 10, TILE_H * 2.4 - 6),
      '#b47fa2'
    )
    isoBox(ctx, x, y + 4, seats, 0.7, 10, {
      top: '#d0605f',
      left: '#a8454a',
      right: '#8d3a3f',
      edge: '#e88c86'
    })
    isoBox(ctx, x + 6, y - 8, seats, 0.25, 12, {
      top: '#c2524f',
      left: '#9a3d42',
      right: '#7f3236'
    })
    plant(ctx, x - hw + 2, y + hh + 6)
  } else if (kind === 'tv') {
    isoBox(ctx, x + hw, y + 2, 2, 0.6, 8, { top: '#5a4a3d', left: '#45382e', right: '#3a2f26' })
    // The screen: a calm original test-card of colored bars.
    const sx = x + hw - 4
    const sy = y - 26
    fillPoly(
      ctx,
      [
        [sx, sy],
        [sx + 26, sy + 13],
        [sx + 26, sy + 31],
        [sx, sy + 18]
      ],
      HOTEL_COLORS.outline
    )
    const bars = ['#f2d16b', '#6bc1ef', '#7bd88f', '#ef8a6b', '#b49acf']
    bars.forEach((color, index) => {
      const bx = sx + 2 + index * 4.6
      fillPoly(
        ctx,
        [
          [bx, sy + 3 + index * 2.3],
          [bx + 4.6, sy + 5.3 + index * 2.3],
          [bx + 4.6, sy + 20.3 + index * 2.3],
          [bx, sy + 18 + index * 2.3]
        ],
        color
      )
    })
    isoBox(ctx, x - hw * 0.4, y + hh * 3, 2.4, 0.8, 6, {
      top: '#5f7fa8',
      left: '#4b6588',
      right: '#3e5472',
      edge: '#86a5cc'
    })
  } else if (kind === 'coffee') {
    isoBox(ctx, x, y, seats, 0.9, 16, {
      top: '#e8e2d4',
      left: '#9b6d4a',
      right: '#7f5739',
      edge: '#fffaf0'
    })
    // Espresso machine and cups.
    isoBox(ctx, x + 6, y - 14, 0.5, 0.4, 12, { top: '#d3d8e0', left: '#8b93a3', right: '#6e7686' })
    rect(ctx, x + 2, y - 5, 2, 2, '#ef6b5b')
    for (let i = 0; i < Math.min(seats, 4); i += 1) {
      rect(ctx, x + 18 + i * 9, y + 3 + i * 4, 3, 3, '#ffffff')
    }
    // Stools for the seats.
    for (let i = 0; i < seats; i += 1) {
      isoBox(ctx, x + i * hw - hw * 0.5 + 8, y + hh * 2.6 + i * hh + 2, 0.35, 0.35, 7, {
        top: '#d0605f',
        left: '#a8454a',
        right: '#8d3a3f'
      })
    }
  } else {
    isoBox(ctx, x, y + 2, seats * 0.8, 1.2, 9, {
      top: '#f2eee4',
      left: '#c7bfae',
      right: '#ada596',
      edge: '#ffffff'
    })
    // Fruit bowl, pizza and plates.
    rect(ctx, x + 8, y + 2, 6, 3, '#f2a84f')
    rect(ctx, x + 9, y + 1, 2, 2, '#e65b5b')
    rect(ctx, x + 12, y + 1, 2, 2, '#7bd88f')
    fillPoly(
      ctx,
      [
        [x + 22, y + 9],
        [x + 30, y + 13],
        [x + 22, y + 15]
      ],
      '#f0c64f'
    )
    rect(ctx, x + 23, y + 11, 1, 1, '#d84d3f')
    rect(ctx, x + 26, y + 12, 1, 1, '#d84d3f')
    plant(ctx, x + seats * hw * 0.8 + 10, y + hh * 2)
  }
}

function plant(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  isoBox(ctx, x, y - 6, 0.35, 0.35, 8, { top: '#5a3e2e', left: '#c0714b', right: '#9c5a3b' })
  rect(ctx, x - 5, y - 20, 10, 10, '#2f7d4f')
  rect(ctx, x - 3, y - 24, 6, 6, '#3f9d63')
  rect(ctx, x - 7, y - 16, 3, 5, '#3f9d63')
  rect(ctx, x + 4, y - 17, 3, 5, '#2a6b44')
  rect(ctx, x - 1, y - 22, 2, 2, '#68c08a')
}

/** The mail slot where letters to and from other servers come and go. */
export function mailSlotSprite(): Sprite {
  return cachedSprite('mailslot', () => {
    const canvas = makeCanvas(22, 30)
    const ctx = context2d(canvas)
    rect(ctx, 6, 22, 2, 7, HOTEL_COLORS.metal)
    rect(ctx, 2, 6, 18, 17, HOTEL_COLORS.outline)
    rect(ctx, 3, 7, 16, 15, '#3f6fd8')
    rect(ctx, 3, 7, 16, 3, '#6b93ee')
    rect(ctx, 6, 12, 10, 2, HOTEL_COLORS.outline)
    rect(ctx, 17, 2, 2, 8, '#e65b5b')
    rect(ctx, 14, 2, 4, 3, '#e65b5b')
    return { canvas, ox: 7, oy: 29 }
  })
}
