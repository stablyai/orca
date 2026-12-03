// The office's words, drawn in screen pixels so they stay sharp at any zoom: project plates, mail
// bubbles, resident names and worktree plates. A later label never covers an earlier one: the
// selected or cursor resident's name comes first, then project plates and mail bubbles, then a few
// matching names, then the rest where they fit. A project
// plate stays inside the office's visible part of the view, shortened with an ellipsis to fit, and
// is left out when there is no room; it is never cut off at the edge of the canvas.
import { isoToWorld } from './hotel-pixels'
import { officeBounds } from './hotel-static-layer'
import { HOTEL_STATE_COLORS, zoneRugColor } from './hotel-sprites'
import { HOTEL_FONT, type HotelFrameInput, type HotelHitBox } from './hotel-scene'

type Rect = { x: number; y: number; w: number; h: number }
/** A project plate narrower than this would say too little to be worth showing. */
const MIN_PLATE_TEXT_PX = 48

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/** Text in screen pixels, so labels stay sharp at any zoom. Returns each mail bubble's hit box. */
export function drawHotelLabels(
  ctx: CanvasRenderingContext2D,
  input: HotelFrameInput,
  heads: ReadonlyMap<string, { x: number; y: number }>,
  bubbles: ReadonlyMap<string, { x: number; y: number }>
): HotelHitBox[] {
  const { camera, dpr, layout } = input
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  const toScreen = (x: number, y: number): { x: number; y: number } => ({
    x: x * camera.scale + camera.ox,
    y: y * camera.scale + camera.oy
  })
  ctx.textBaseline = 'middle'
  const placed: Rect[] = []
  const place = (rect: Rect, force: boolean): boolean => {
    if (!force && placed.some((other) => overlaps(rect, other))) {
      return false
    }
    placed.push(rect)
    return true
  }
  // A name is never cut by the canvas edge: one not wholly in view is left out.
  const inView = (rect: Rect): boolean =>
    rect.x >= 0 && rect.y >= 0 && rect.x + rect.w <= input.width && rect.y + rect.h <= input.height
  // Names, by priority: 2 the selected, hovered or keyboard-cursor resident (placed before anything
  // else, so nothing covers or is cut by it); 1 a few search or filter matches; 0 everyone else.
  const showAll = camera.scale >= 2.4
  const tierOf = (key: string): number =>
    key === input.selectedKey || key === input.hoveredKey || key === input.cursorKey
      ? 2
      : input.matches !== null && input.matches.has(key) && input.matches.size <= 12
        ? 1
        : showAll && (input.matches === null || input.matches.has(key))
          ? 0
          : -1
  const drawNames = (tier: number): void => {
    ctx.font = `500 11px ${HOTEL_FONT}`
    for (const resident of input.residents) {
      const head = heads.get(resident.key)
      if (!head || tierOf(resident.key) !== tier) {
        continue
      }
      const point = toScreen(head.x, head.y - 17)
      let rect = plateRect(ctx, resident.name, point.x, point.y - 6, 160)
      for (let lift = 0; tier === 1 && lift < 4 && placed.some((o) => overlaps(rect, o)); lift++) {
        rect = { ...rect, y: rect.y - rect.h - 2 }
      }
      if (tier === 2) {
        // The chosen resident's name is nudged into view rather than cut.
        rect = {
          ...rect,
          x: Math.min(Math.max(rect.x, 2), input.width - rect.w - 2),
          y: Math.min(Math.max(rect.y, 2), input.height - rect.h - 2)
        }
      }
      if (inView(rect) && place(rect, tier === 2)) {
        drawPlate(ctx, rect, HOTEL_STATE_COLORS[resident.state], '#1d1a26')
      }
    }
  }
  drawNames(2)
  // Project plates on each rug's front-left edge, in front of every desk.
  ctx.font = `600 13px ${HOTEL_FONT}`
  const office = officeBounds(layout)
  const topLeft = toScreen(office.x, office.y)
  const bottomRight = toScreen(office.x + office.w, office.y + office.h)
  const room = {
    left: Math.max(4, topLeft.x),
    right: Math.min(input.width - 4, bottomRight.x),
    top: Math.max(4, topLeft.y),
    bottom: Math.min(input.height - 4, bottomRight.y)
  }
  const maxWidth = Math.min(220, room.right - room.left - 10)
  for (const zone of maxWidth >= MIN_PLATE_TEXT_PX ? layout.zones : []) {
    const corner = isoToWorld(zone.tx + 1.5, zone.ty + zone.depth - 0.2)
    const point = toScreen(corner.x, corner.y)
    const measured = plateRect(ctx, zone.name, point.x, point.y + 4, maxWidth)
    // Only nudged into view when it would already be partly there; a rug panned away has no plate.
    if (
      measured.x + measured.w < room.left ||
      measured.x > room.right ||
      measured.y + measured.h < room.top ||
      measured.y > room.bottom
    ) {
      continue
    }
    const rect = {
      ...measured,
      x: Math.round(Math.min(Math.max(measured.x, room.left), room.right - measured.w)),
      y: Math.round(Math.min(Math.max(measured.y, room.top), room.bottom - measured.h))
    }
    if (place(rect, false)) {
      drawPlate(ctx, rect, zoneRugColor(zone.id), '#1d1a26')
    }
  }
  // Mail bubbles: one per live exchange, stacked upward where they would meet.
  ctx.font = `600 11px ${HOTEL_FONT}`
  const hits: HotelHitBox[] = []
  for (const exchange of input.exchanges) {
    const at = bubbles.get(exchange.id)
    if (!at) {
      continue
    }
    const point = toScreen(at.x, at.y)
    const text = exchange.count > 1 ? `✉ ×${exchange.count}` : '✉'
    let rect = plateRect(ctx, text, point.x, point.y, 120)
    for (let lift = 0; lift < 8 && placed.some((other) => overlaps(rect, other)); lift += 1) {
      rect = { ...rect, y: rect.y - rect.h - 2 }
    }
    place(rect, true)
    const dim =
      input.matches !== null &&
      !(exchange.from.residentKey && input.matches.has(exchange.from.residentKey)) &&
      !(exchange.to.residentKey && input.matches.has(exchange.to.residentKey))
    ctx.globalAlpha = dim ? 0.35 : 1
    const hovered = input.hoveredKey === exchange.id
    drawPlate(ctx, rect, hovered ? '#ffe9a8' : '#fffaf0', '#1d1a26')
    ctx.globalAlpha = 1
    hits.push({ kind: 'exchange', key: exchange.id, x: rect.x, y: rect.y, w: rect.w, h: rect.h })
  }
  // The few matching names next, lifted to find room; everyone else only where they fit.
  drawNames(1)
  drawNames(0)
  if (camera.scale >= 1.6) {
    for (const cluster of layout.clusters) {
      // On the floor in front of the cluster's first desk.
      const corner = isoToWorld(cluster.tx + 0.2, cluster.ty + 1.45)
      const point = toScreen(corner.x, corner.y)
      const rect = plateRect(ctx, cluster.name, point.x, point.y, 220)
      if (inView(rect) && place(rect, false)) {
        drawPlate(ctx, rect, '#f4efe2', '#4a4058')
      }
    }
  }
  return hits
}

type PlateRect = Rect & { label: string }

/** Measure a plate centred on (cx, cy), shortening its text to fit `maxWidth`. */
function plateRect(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  cy: number,
  maxWidth: number
): PlateRect {
  let label = text
  while (label.length > 1 && ctx.measureText(label).width > maxWidth) {
    label = `${label.slice(0, -2)}…`
  }
  const w = Math.ceil(ctx.measureText(label).width) + 10
  return { label, x: Math.round(cx - w / 2), y: Math.round(cy - 8), w, h: 16 }
}

function drawPlate(
  ctx: CanvasRenderingContext2D,
  rect: PlateRect,
  fill: string,
  ink: string
): void {
  ctx.fillStyle = '#1d1a26'
  ctx.fillRect(rect.x - 1, rect.y - 1, rect.w + 2, rect.h + 2)
  ctx.fillStyle = fill
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h)
  ctx.fillStyle = 'rgba(255,255,255,0.35)'
  ctx.fillRect(rect.x, rect.y, rect.w, 1)
  ctx.fillStyle = ink
  ctx.fillText(rect.label, rect.x + 5, rect.y + 8.5)
}
