// The room itself: parquet floor tiles and the two back walls with their windows and decorations.
import { diamond, fillPoly, rect, shade, TILE_H, TILE_W } from './hotel-pixels'
import { HOTEL_COLORS } from './hotel-sprites'

/** One floor tile, `fill` with a grout line; drawn at its top vertex. */
export function drawFloorTile(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  fill: string
): void {
  fillPoly(ctx, diamond(x, y, TILE_W, TILE_H), HOTEL_COLORS.grout)
  fillPoly(ctx, diamond(x, y + 1, TILE_W - 4, TILE_H - 2), fill)
}

export const WALL_HEIGHT = 56

/** The back-left wall face along one tile edge, from (x, y) going down-left. */
export function drawLeftWallSegment(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  decoration: 'plain' | 'poster' | 'clock' | 'shelf',
  seed: number
): void {
  const hw = TILE_W / 2
  const hh = TILE_H / 2
  const top = y - WALL_HEIGHT
  fillPoly(
    ctx,
    [
      [x, top],
      [x - hw, top + hh],
      [x - hw, y + hh],
      [x, y]
    ],
    HOTEL_COLORS.wallLight
  )
  fillPoly(
    ctx,
    [
      [x, y - 5],
      [x - hw, y + hh - 5],
      [x - hw, y + hh],
      [x, y]
    ],
    HOTEL_COLORS.baseboard
  )
  fillPoly(
    ctx,
    [
      [x, top],
      [x - hw, top + hh],
      [x - hw, top + hh + 3],
      [x, top + 3]
    ],
    HOTEL_COLORS.trim
  )
  const cx = x - hw / 2
  const cy = top + 20 + hh / 2
  if (decoration === 'poster') {
    const hue = ['#ef8a6b', '#6bc1ef', '#f2d16b', '#9b8bef'][seed % 4]
    fillPoly(
      ctx,
      [
        [cx + 4, cy - 8],
        [cx - 4, cy - 4],
        [cx - 4, cy + 8],
        [cx + 4, cy + 4]
      ],
      HOTEL_COLORS.outline
    )
    fillPoly(
      ctx,
      [
        [cx + 3, cy - 6],
        [cx - 3, cy - 3],
        [cx - 3, cy + 6],
        [cx + 3, cy + 3]
      ],
      hue
    )
    fillPoly(
      ctx,
      [
        [cx + 3, cy - 1],
        [cx - 3, cy + 2],
        [cx - 3, cy + 6],
        [cx + 3, cy + 3]
      ],
      shade(hue, -0.35)
    )
  } else if (decoration === 'clock') {
    rect(ctx, cx - 3, cy - 4, 6, 7, HOTEL_COLORS.outline)
    rect(ctx, cx - 2, cy - 3, 4, 5, '#f4f1e6')
    rect(ctx, cx, cy - 2, 1, 2, HOTEL_COLORS.outline)
    rect(ctx, cx, cy, 2, 1, HOTEL_COLORS.outline)
  } else if (decoration === 'shelf') {
    fillPoly(
      ctx,
      [
        [cx + 6, cy + 1],
        [cx - 6, cy + 7],
        [cx - 6, cy + 9],
        [cx + 6, cy + 3]
      ],
      HOTEL_COLORS.woodLeft
    )
    rect(ctx, cx - 4, cy + 1, 2, 5, '#e66b5b')
    rect(ctx, cx - 1, cy - 1, 2, 6, '#5bb0e6')
    rect(ctx, cx + 2, cy - 2, 2, 5, '#f0c64f')
  }
}

/** The back-right wall face along one tile edge, from (x, y) going down-right, with a window. */
export function drawRightWallSegment(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  window: boolean
): void {
  const hw = TILE_W / 2
  const hh = TILE_H / 2
  const top = y - WALL_HEIGHT
  fillPoly(
    ctx,
    [
      [x, top],
      [x + hw, top + hh],
      [x + hw, y + hh],
      [x, y]
    ],
    HOTEL_COLORS.wall
  )
  fillPoly(
    ctx,
    [
      [x, y - 5],
      [x + hw, y + hh - 5],
      [x + hw, y + hh],
      [x, y]
    ],
    HOTEL_COLORS.baseboard
  )
  fillPoly(
    ctx,
    [
      [x, top],
      [x + hw, top + hh],
      [x + hw, top + hh + 3],
      [x, top + 3]
    ],
    HOTEL_COLORS.trim
  )
  if (window) {
    const wx = x + 3
    const wy = top + 12
    fillPoly(
      ctx,
      [
        [wx, wy],
        [wx + 10, wy + 5],
        [wx + 10, wy + 27],
        [wx, wy + 22]
      ],
      HOTEL_COLORS.wallDark
    )
    fillPoly(
      ctx,
      [
        [wx + 1, wy + 2],
        [wx + 9, wy + 6],
        [wx + 9, wy + 25],
        [wx + 1, wy + 21]
      ],
      HOTEL_COLORS.glass
    )
    fillPoly(
      ctx,
      [
        [wx + 2, wy + 4],
        [wx + 4, wy + 5],
        [wx + 4, wy + 13],
        [wx + 2, wy + 12]
      ],
      HOTEL_COLORS.glassShine
    )
    fillPoly(
      ctx,
      [
        [wx + 1, wy + 12],
        [wx + 9, wy + 16],
        [wx + 9, wy + 17],
        [wx + 1, wy + 13]
      ],
      HOTEL_COLORS.wallDark
    )
  }
}
