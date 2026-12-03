// Screen-space overlays on the office: state markers when zoomed far out, the keyboard cursor's
// focus frame, and the still path of a mail exchange when motion is reduced.
import { HOTEL_COLORS, HOTEL_STATE_COLORS } from './hotel-sprites'
import type { HotelFrameInput, HotelHitBox } from './hotel-scene'

/** Zoomed far out, sprites are a pixel or two: each resident also gets a state-coloured marker of a
 *  fixed screen size, so who is working or needs you stays visible when everyone is in frame. */
export function drawStateMarkers(
  ctx: CanvasRenderingContext2D,
  input: HotelFrameInput,
  heads: ReadonlyMap<string, { x: number; y: number }>
): void {
  const { camera, dpr, matches } = input
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  for (const resident of input.residents) {
    const head = heads.get(resident.key)
    if (!head) {
      continue
    }
    const x = Math.round(head.x * camera.scale + camera.ox) - 2
    const y = Math.round(head.y * camera.scale + camera.oy) - 2
    ctx.globalAlpha = matches !== null && !matches.has(resident.key) ? 0.22 : 1
    if (resident.key === input.cursorKey) {
      ctx.fillStyle = HOTEL_COLORS.focus
      ctx.fillRect(x - 3, y - 3, 10, 10)
    } else {
      ctx.fillStyle = HOTEL_COLORS.outline
      ctx.fillRect(x - 1, y - 1, 6, 6)
    }
    ctx.fillStyle =
      resident.key === input.selectedKey ? '#ffe27a' : HOTEL_STATE_COLORS[resident.state]
    ctx.fillRect(x, y, 4, 4)
  }
  ctx.globalAlpha = 1
}

/** The keyboard cursor: a frame in the focus colour around the resident, over everything else. */
export function drawFocusFrame(ctx: CanvasRenderingContext2D, box: HotelHitBox, dpr: number): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  const x = Math.round(box.x) - 4
  const y = Math.round(box.y) - 4
  const w = Math.round(box.w) + 8
  const h = Math.round(box.h) + 8
  ctx.fillStyle = HOTEL_COLORS.outline
  ctx.fillRect(x - 1, y - 1, w + 2, 5)
  ctx.fillRect(x - 1, y + h - 4, w + 2, 5)
  ctx.fillRect(x - 1, y - 1, 5, h + 2)
  ctx.fillRect(x + w - 4, y - 1, 5, h + 2)
  ctx.fillStyle = HOTEL_COLORS.focus
  ctx.fillRect(x, y, w, 3)
  ctx.fillRect(x, y + h - 3, w, 3)
  ctx.fillRect(x, y, 3, h)
  ctx.fillRect(x + w - 3, y, 3, h)
}

export function drawDashedLine(
  ctx: CanvasRenderingContext2D,
  from: { x: number; y: number },
  to: { x: number; y: number }
): void {
  const steps = Math.max(1, Math.floor(Math.hypot(to.x - from.x, to.y - from.y) / 4))
  ctx.fillStyle = '#fffaf0'
  for (let i = 0; i <= steps; i += 2) {
    const t = i / steps
    ctx.fillRect(
      Math.round(from.x + (to.x - from.x) * t),
      Math.round(from.y + (to.y - from.y) * t),
      1,
      1
    )
  }
}
