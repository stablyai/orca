// Pixel primitives for the Hotel's art: crisp scanline fills (no anti-aliasing) on small offscreen
// canvases that the office then scales by whole pixels.

export const TILE_W = 32
export const TILE_H = 16

export type Point = readonly [number, number]

/** Tile coordinates to world pixels (the top vertex of the tile's diamond). */
export function isoToWorld(tx: number, ty: number): { x: number; y: number } {
  return { x: (tx - ty) * (TILE_W / 2), y: (tx + ty) * (TILE_H / 2) }
}

export function makeCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.ceil(width))
  canvas.height = Math.max(1, Math.ceil(height))
  return canvas
}

export function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('Canvas 2D is unavailable')
  }
  ctx.imageSmoothingEnabled = false
  return ctx
}

/** Fill a polygon by scanlines, sampling pixel centers, so edges stay hard. */
export function fillPoly(
  ctx: CanvasRenderingContext2D,
  points: readonly Point[],
  color: string
): void {
  let minY = Infinity
  let maxY = -Infinity
  for (const [, y] of points) {
    minY = Math.min(minY, y)
    maxY = Math.max(maxY, y)
  }
  ctx.fillStyle = color
  for (let y = Math.floor(minY); y < Math.ceil(maxY); y += 1) {
    const sample = y + 0.5
    const xs: number[] = []
    for (let i = 0; i < points.length; i += 1) {
      const [x1, y1] = points[i]
      const [x2, y2] = points[(i + 1) % points.length]
      if ((y1 <= sample && y2 > sample) || (y2 <= sample && y1 > sample)) {
        xs.push(x1 + ((sample - y1) / (y2 - y1)) * (x2 - x1))
      }
    }
    xs.sort((a, b) => a - b)
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const from = Math.round(xs[i])
      const to = Math.round(xs[i + 1])
      if (to > from) {
        ctx.fillRect(from, y, to - from, 1)
      }
    }
  }
}

export function rect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string
): void {
  ctx.fillStyle = color
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h))
}

/** An isometric diamond whose top vertex is at (x, y), `w` wide and `h` tall. */
export function diamond(x: number, y: number, w: number, h: number): Point[] {
  return [
    [x, y],
    [x + w / 2, y + h / 2],
    [x, y + h],
    [x - w / 2, y + h / 2]
  ]
}

/**
 * An isometric box: footprint `a` tiles along x and `b` along y, raised `height` pixels, with the
 * footprint's top vertex at (x, y + height). Faces are shaded light-from-the-left.
 */
export function isoBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  a: number,
  b: number,
  height: number,
  colors: { top: string; left: string; right: string; edge?: string }
): void {
  const hw = TILE_W / 2
  const hh = TILE_H / 2
  const top: Point = [x, y]
  const right: Point = [x + a * hw, y + a * hh]
  const bottom: Point = [x + (a - b) * hw, y + (a + b) * hh]
  const left: Point = [x - b * hw, y + b * hh]
  const down = (p: Point): Point => [p[0], p[1] + height]
  fillPoly(ctx, [left, bottom, down(bottom), down(left)], colors.left)
  fillPoly(ctx, [bottom, right, down(right), down(bottom)], colors.right)
  fillPoly(ctx, [top, right, bottom, left], colors.top)
  if (colors.edge) {
    // A one-pixel highlight along the front edges of the top.
    ctx.fillStyle = colors.edge
    // left→bottom runs `a` tiles; bottom→right runs `b` tiles.
    const steps = Math.max(1, Math.round(a * hw))
    for (let i = 0; i < steps; i += 1) {
      ctx.fillRect(Math.round(left[0] + i), Math.round(left[1] + i / 2), 1, 1)
    }
    const steps2 = Math.max(1, Math.round(b * hw))
    for (let i = 0; i < steps2; i += 1) {
      ctx.fillRect(Math.round(bottom[0] + i), Math.round(bottom[1] - i / 2), 1, 1)
    }
  }
}

/** Blend two #rrggbb colors; `t` 0 gives `a`, 1 gives `b`. */
export function mix(a: string, b: string, t: number): string {
  const pa = Number.parseInt(a.slice(1), 16)
  const pb = Number.parseInt(b.slice(1), 16)
  const channel = (shift: number): number => {
    const ca = (pa >> shift) & 0xff
    const cb = (pb >> shift) & 0xff
    return Math.round(ca + (cb - ca) * t)
  }
  return `#${((channel(16) << 16) | (channel(8) << 8) | channel(0)).toString(16).padStart(6, '0')}`
}

export function shade(color: string, amount: number): string {
  return amount >= 0 ? mix(color, '#ffffff', amount) : mix(color, '#000000', -amount)
}

/** Draw a 1-bit glyph given as rows of '#' and '.' characters. */
export function glyph(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rows: readonly string[],
  color: string
): void {
  ctx.fillStyle = color
  rows.forEach((row, dy) => {
    for (let dx = 0; dx < row.length; dx += 1) {
      if (row[dx] === '#') {
        ctx.fillRect(x + dx, y + dy, 1, 1)
      }
    }
  })
}

/** Draw a cached sprite with its anchor at (x, y), on whole pixels. */
export function drawSprite(
  ctx: CanvasRenderingContext2D,
  sprite: { canvas: HTMLCanvasElement; ox: number; oy: number },
  x: number,
  y: number
): void {
  ctx.drawImage(sprite.canvas, Math.round(x - sprite.ox), Math.round(y - sprite.oy))
}
