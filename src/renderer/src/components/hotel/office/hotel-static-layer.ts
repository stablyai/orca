// The office's still parts: walls, floor, project rugs, amenities and the mail slot. They are cached
// as small chunks rendered at a resolution matched to the zoom, built only where the view looks, so
// memory follows the viewport rather than the size of the office (100 projects would otherwise be a
// single bitmap of hundreds of megabytes). Residents and everything that moves are drawn on top.
import type { HotelOfficeLayout } from '../model/hotel-office-layout'
import { context2d, drawSprite, isoToWorld, makeCanvas, TILE_H, TILE_W } from './hotel-pixels'
import { drawAmenity, HOTEL_COLORS, mailSlotSprite, zoneRugColor } from './hotel-sprites'
import {
  drawFloorTile,
  drawLeftWallSegment,
  drawRightWallSegment,
  WALL_HEIGHT
} from './hotel-room-sprites'

/** World-pixel bounds of everything drawn. */
export function officeBounds(layout: HotelOfficeLayout): {
  x: number
  y: number
  w: number
  h: number
} {
  const left = -layout.depth * (TILE_W / 2) - 8
  const right = layout.width * (TILE_W / 2) + 8
  const top = -WALL_HEIGHT - 12
  const bottom = (layout.width + layout.depth) * (TILE_H / 2) + 12
  return { x: left, y: top, w: right - left, h: bottom - top }
}

/** The zoom that shows the whole office in a `width` × `height` view, with a margin. */
export function hotelFitScale(layout: HotelOfficeLayout, width: number, height: number): number {
  const bounds = officeBounds(layout)
  return Math.min(width / bounds.w, height / bounds.h) * 0.94
}

export function mailSlotTile(layout: HotelOfficeLayout): { tx: number; ty: number } {
  return { tx: layout.width - 1.2, ty: 0.6 }
}

type WorldRect = { x0: number; y0: number; x1: number; y1: number }

/** Paint the still parts that can reach `rect` (world pixels); everything else is skipped. */
function paintStatic(
  ctx: CanvasRenderingContext2D,
  layout: HotelOfficeLayout,
  rugAt: ReadonlyMap<string, string>,
  rect: WorldRect
): void {
  const near = (x: number, y: number, margin: number): boolean =>
    x > rect.x0 - margin && x < rect.x1 + margin && y > rect.y0 - margin && y < rect.y1 + margin
  // Walls first: back-left along tx = 0, back-right along ty = 0.
  for (let ty = 0; ty < layout.depth; ty += 1) {
    const { x, y } = isoToWorld(0, ty)
    if (near(x, y, WALL_HEIGHT + 24)) {
      const decoration =
        ty % 7 === 2 ? 'poster' : ty % 7 === 4 ? 'clock' : ty % 7 === 6 ? 'shelf' : 'plain'
      drawLeftWallSegment(ctx, x, y, decoration, ty)
    }
  }
  for (let tx = 0; tx < layout.width; tx += 1) {
    const { x, y } = isoToWorld(tx, 0)
    if (near(x, y, WALL_HEIGHT + 24)) {
      drawRightWallSegment(ctx, x, y, tx % 3 === 1)
    }
  }
  // Floor: parquet everywhere, a rug per project desk area, a carpet under the amenities.
  for (let ty = 0; ty < layout.depth; ty += 1) {
    for (let tx = 0; tx < layout.width; tx += 1) {
      const { x, y } = isoToWorld(tx, ty)
      if (!near(x, y + TILE_H / 2, TILE_W)) {
        continue
      }
      const rug = rugAt.get(`${tx},${ty}`)
      const amenityArea = ty < 5
      const fill =
        rug ??
        (amenityArea
          ? (tx + ty) % 2 === 0
            ? '#cdb592'
            : '#c4ab86'
          : (tx + ty) % 2 === 0
            ? HOTEL_COLORS.floorA
            : HOTEL_COLORS.floorB)
      drawFloorTile(ctx, x, y, fill)
    }
  }
  for (const amenity of layout.amenities) {
    const { x, y } = isoToWorld(amenity.tx, amenity.ty)
    if (near(x, y, 200)) {
      drawAmenity(ctx, amenity.kind, x, y, Math.min(4, amenity.spots.length))
    }
  }
  const slot = mailSlotTile(layout)
  const slotPoint = isoToWorld(slot.tx, slot.ty)
  if (near(slotPoint.x, slotPoint.y, 64)) {
    drawSprite(ctx, mailSlotSprite(), slotPoint.x, slotPoint.y)
  }
}

function rugMap(layout: HotelOfficeLayout): Map<string, string> {
  const rugAt = new Map<string, string>()
  for (const zone of layout.zones) {
    const rug = zoneRugColor(zone.id)
    for (let dy = 0; dy < zone.depth; dy += 1) {
      for (let dx = 0; dx < zone.width; dx += 1) {
        const edge = dx === 0 || dy === 0 || dx === zone.width - 1 || dy === zone.depth - 1
        rugAt.set(`${zone.tx + dx},${zone.ty + dy}`, edge ? rug : mixRug(rug, (dx + dy) % 2 === 0))
      }
    }
  }
  return rugAt
}

/** Device pixels on a side of one cached chunk. */
const CHUNK_PX = 512
/** Chunks kept beyond those in view (1 MiB each), oldest use dropped first. Chunks in view are
 *  always kept; each covers 256 to 512 device pixels on screen, so they scale with the viewport. */
export const HOTEL_STATIC_CHUNK_LIMIT = 128

type StaticCache = {
  layout: HotelOfficeLayout
  key: string
  rugAt: Map<string, string>
  chunks: Map<string, HTMLCanvasElement>
}
let cache: StaticCache | null = null

/** Chunk resolution for a zoom: the coarsest power of two that is still at least as sharp as the
 *  screen, never above one world pixel per chunk pixel (the art is upscaled from there). */
export function hotelStaticResolution(deviceScale: number): number {
  if (deviceScale >= 1) {
    return 1
  }
  return 2 ** -Math.floor(Math.log2(1 / deviceScale))
}

/** Draw the still parts visible in the view, building any missing chunk. */
export function drawHotelStatic(
  ctx: CanvasRenderingContext2D,
  layout: HotelOfficeLayout,
  camera: { scale: number; ox: number; oy: number },
  view: { width: number; height: number; dpr: number }
): void {
  if (cache?.layout !== layout) {
    const key = hotelOfficeShapeKey(layout)
    cache =
      cache?.key === key
        ? { ...cache, layout }
        : { layout, key, rugAt: rugMap(layout), chunks: new Map() }
  }
  const { chunks, rugAt } = cache
  const deviceScale = camera.scale * view.dpr
  const resolution = hotelStaticResolution(deviceScale)
  const span = CHUNK_PX / resolution
  const bounds = officeBounds(layout)
  const x0 = Math.max(bounds.x, -camera.ox / camera.scale)
  const y0 = Math.max(bounds.y, -camera.oy / camera.scale)
  const x1 = Math.min(bounds.x + bounds.w, (view.width - camera.ox) / camera.scale)
  const y1 = Math.min(bounds.y + bounds.h, (view.height - camera.oy) / camera.scale)
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.imageSmoothingEnabled = false
  let inView = 0
  const toDevice = (world: number, offset: number): number =>
    Math.round((world * camera.scale + offset) * view.dpr)
  for (let cy = Math.floor(y0 / span); cy * span < y1; cy += 1) {
    for (let cx = Math.floor(x0 / span); cx * span < x1; cx += 1) {
      const id = `${resolution}:${cx}:${cy}`
      let chunk = chunks.get(id)
      if (chunk) {
        chunks.delete(id)
      } else {
        chunk = makeCanvas(CHUNK_PX, CHUNK_PX)
        const chunkCtx = context2d(chunk)
        chunkCtx.imageSmoothingEnabled = false
        chunkCtx.setTransform(resolution, 0, 0, resolution, -cx * CHUNK_PX, -cy * CHUNK_PX)
        paintStatic(chunkCtx, layout, rugAt, {
          x0: cx * span,
          y0: cy * span,
          x1: (cx + 1) * span,
          y1: (cy + 1) * span
        })
      }
      chunks.set(id, chunk)
      inView += 1
      // Rounded edges shared with the neighbours, so chunks meet without seams.
      const left = toDevice(cx * span, camera.ox)
      const top = toDevice(cy * span, camera.oy)
      const right = toDevice((cx + 1) * span, camera.ox)
      const bottom = toDevice((cy + 1) * span, camera.oy)
      ctx.drawImage(chunk, left, top, right - left, bottom - top)
    }
  }
  while (chunks.size > Math.max(HOTEL_STATIC_CHUNK_LIMIT, inView)) {
    const oldest = chunks.keys().next().value
    if (oldest === undefined) {
      break
    }
    chunks.delete(oldest)
  }
  ctx.restore()
}

/** How many chunks are cached now; for tests of the memory bound. */
export function hotelStaticChunkCount(): number {
  return cache?.chunks.size ?? 0
}

function mixRug(rug: string, even: boolean): string {
  return even ? rug : shadeHex(rug, 0.08)
}

function shadeHex(color: string, amount: number): string {
  const value = Number.parseInt(color.slice(1), 16)
  const lift = (channel: number): number => Math.round(channel + (255 - channel) * amount)
  const r = lift((value >> 16) & 0xff)
  const g = lift((value >> 8) & 0xff)
  const b = lift(value & 0xff)
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`
}

/** The office's shape: what the static layer depends on; who sits where does not change it. */
export function hotelOfficeShapeKey(layout: HotelOfficeLayout): string {
  return JSON.stringify([
    layout.width,
    layout.depth,
    layout.zones.map((zone) => [zone.id, zone.name, zone.tx, zone.ty, zone.width, zone.depth])
  ])
}
