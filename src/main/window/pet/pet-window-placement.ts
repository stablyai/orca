import type { Display, Point, Rectangle, Size } from 'electron'

/** The pet's feet: its bottom center, so resizing or switching pets keeps it standing in place. */
export type PetWindowAnchor = Point

const DEFAULT_MARGIN = { right: 64, bottom: 16 }

// Whole and rounded one way only, or an odd-width pet would creep a pixel on every drag.
const halfWidth = (size: Pick<Size, 'width'>): number => Math.floor(size.width / 2)

export function defaultPetWindowAnchor(primary: Pick<Display, 'workArea'>, size: Size): Point {
  const { x, y, width, height } = primary.workArea
  return {
    x: x + width - DEFAULT_MARGIN.right - halfWidth(size),
    y: y + height - DEFAULT_MARGIN.bottom
  }
}

// An area ends one short of x + width, where the next display begins.
function distanceToArea(point: Point, area: Rectangle): number {
  const dx = Math.max(area.x - point.x, 0, point.x - (area.x + area.width - 1))
  const dy = Math.max(area.y - point.y, 0, point.y - (area.y + area.height - 1))
  return Math.hypot(dx, dy)
}

/** Whole-window bounds on the nearest display, so an unplugged monitor never strands the pet. */
export function petWindowBounds(
  anchor: PetWindowAnchor,
  size: Size,
  displays: readonly Pick<Display, 'workArea'>[]
): Rectangle {
  const x = anchor.x - halfWidth(size)
  const y = anchor.y - size.height
  if (displays.length === 0) {
    return { x, y, ...size }
  }
  // The feet's last row, not the edge below it, which a display underneath would share.
  const feet = { x: anchor.x, y: anchor.y - 1 }
  const { workArea } = displays.reduce((nearest, display) =>
    distanceToArea(feet, display.workArea) < distanceToArea(feet, nearest.workArea)
      ? display
      : nearest
  )
  const clamp = (value: number, start: number, room: number): number =>
    Math.min(Math.max(value, start), start + Math.max(0, room))
  return {
    x: clamp(x, workArea.x, workArea.width - size.width),
    y: clamp(y, workArea.y, workArea.height - size.height),
    ...size
  }
}

export function petWindowAnchorOf(bounds: Rectangle): PetWindowAnchor {
  return { x: bounds.x + halfWidth(bounds), y: bounds.y + bounds.height }
}
