// Screen geometry for the office canvas: a visible keyboard cursor moves from resident to resident
// in screen space, the view follows it so it is never off screen, and who is in view is counted.
import type { HotelCamera, HotelFrameResult, HotelHitBox } from './hotel-scene'

function centre(box: HotelHitBox): { x: number; y: number } {
  return { x: box.x + box.w / 2, y: box.y + box.h / 2 }
}

/** The resident nearest to `fromKey` in the direction (dx, dy), favouring ones straight ahead. */
export function hotelResidentInDirection(
  hits: readonly HotelHitBox[],
  fromKey: string,
  dx: number,
  dy: number
): string | null {
  const residents = hits.filter((hit) => hit.kind === 'resident')
  const from = residents.find((hit) => hit.key === fromKey)
  if (!from) {
    return residents[0]?.key ?? null
  }
  const origin = centre(from)
  let best: { key: string; cost: number } | null = null
  for (const hit of residents) {
    if (hit.key === fromKey) {
      continue
    }
    const point = centre(hit)
    const ahead = (point.x - origin.x) * dx + (point.y - origin.y) * dy
    if (ahead <= 0) {
      continue
    }
    const aside = Math.abs((point.x - origin.x) * dy - (point.y - origin.y) * dx)
    const cost = ahead + aside * 2
    if (!best || cost < best.cost) {
      best = { key: hit.key, cost }
    }
  }
  return best?.key ?? null
}

/** The resident drawn nearest the middle of the view: where a keyboard cursor starts. */
export function hotelResidentNearest(
  hits: readonly HotelHitBox[],
  x: number,
  y: number
): string | null {
  let best: { key: string; distance: number } | null = null
  for (const hit of hits) {
    if (hit.kind !== 'resident') {
      continue
    }
    const point = centre(hit)
    const distance = Math.hypot(point.x - x, point.y - y)
    if (!best || distance < best.distance) {
      best = { key: hit.key, distance }
    }
  }
  return best?.key ?? null
}

/** A camera that brings `box` into view with a margin, or the same camera if it is already in view. */
export function hotelCameraShowing(
  camera: HotelCamera,
  box: HotelHitBox,
  view: { width: number; height: number }
): HotelCamera {
  const margin = 48
  const inside =
    box.x >= margin &&
    box.y >= margin &&
    box.x + box.w <= view.width - margin &&
    box.y + box.h <= view.height - margin
  if (inside) {
    return camera
  }
  const point = centre(box)
  return {
    ...camera,
    ox: camera.ox + view.width / 2 - point.x,
    oy: camera.oy + view.height / 2 - point.y
  }
}

/** Residents whose centre is inside the view. */
export function hotelResidentsInView(
  hits: readonly HotelHitBox[],
  view: { width: number; height: number }
): number {
  return hits.filter((hit) => {
    const point = centre(hit)
    return (
      hit.kind === 'resident' &&
      point.x >= 0 &&
      point.y >= 0 &&
      point.x <= view.width &&
      point.y <= view.height
    )
  }).length
}

/** Observable proof on the canvas box, per frame: how many residents are drawn inside the view (Fit
 *  fits everyone), and where idle residents are (amenity, strolling, walking). */
export function publishHotelFrameFacts(
  box: HTMLElement,
  frame: Pick<HotelFrameResult, 'hitBoxes' | 'placements'>,
  view: { width: number; height: number }
): void {
  const inView = String(hotelResidentsInView(frame.hitBoxes, view))
  if (box.dataset.hotelInView !== inView) {
    box.dataset.hotelInView = inView
  }
  const { amenity, stroll, walking } = frame.placements
  const placed = `${amenity} ${stroll} ${walking}`
  if (box.dataset.hotelIdlePlacements !== placed) {
    box.dataset.hotelIdlePlacements = placed
  }
}
