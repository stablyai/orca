import { MEDIA_VIEWER_PAN_INSETS } from './native-chat-media-viewer-insets'
import type { NativeChatNoteMark } from './native-chat-media-notes'

type Rect = { left: number; top: number; right: number; bottom: number }
type Size = { width: number; height: number }
export type NativeChatNoteBubblePlace = { left: number; top: number; side: string }

/** Space between a number and its note, and the least kept to the window's edges. */
const GAP = 9
const EDGE = 12

export type NativeChatMediaView = {
  size: Size
  scale: number
  offset: { x: number; y: number }
}

/** A mark's number as drawn (see NativeChatMediaMarks), and the part of the picture it is about. */
function markRects(
  mark: NativeChatNoteMark,
  { size, scale, offset }: NativeChatMediaView
): { badge: Rect; about: Rect } {
  const width = size.width * scale
  const height = size.height * scale
  const x = offset.x + mark.x * width
  const y = offset.y + mark.y * height
  return mark.kind === 'box'
    ? {
        badge: { left: x - 8, top: y - 8, right: x + 12, bottom: y + 12 },
        about: { left: x, top: y, right: x + mark.width * width, bottom: y + mark.height * height }
      }
    : {
        badge: { left: x + 2, top: y - 24, right: x + 22, bottom: y - 4 },
        about: { left: x - 60, top: y - 18, right: x + 8, bottom: y + 28 }
      }
}

const overlap = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))

/** Puts a note right beside its number, inside the window, clear of the toolbar and, where it can,
 *  of the spot it is about. `side`, where it is now, is kept unless another is much better, so
 *  typing never makes it jump. */
export function nativeChatNoteBubblePlace({
  mark,
  view,
  viewport,
  bubble,
  toolbar,
  side
}: {
  mark: NativeChatNoteMark
  /** Null when the media isn't laid out: the note goes in the middle. */
  view: NativeChatMediaView | null
  viewport: Size
  bubble: Size
  /** How much of the bottom the toolbar covers. */
  toolbar: number
  side?: string
}): NativeChatNoteBubblePlace {
  const maxLeft = Math.max(EDGE, viewport.width - EDGE - bubble.width)
  const minTop = MEDIA_VIEWER_PAN_INSETS.top + 8
  const maxTop = Math.max(minTop, viewport.height - EDGE - bubble.height)
  const clampLeft = (left: number): number => Math.min(maxLeft, Math.max(EDGE, left))
  const clampTop = (top: number): number => Math.min(maxTop, Math.max(minTop, top))
  if (!view) {
    return {
      left: clampLeft((viewport.width - bubble.width) / 2),
      top: clampTop((viewport.height - bubble.height) / 2),
      side: 'middle'
    }
  }
  const { badge, about } = markRects(mark, view)
  const options: NativeChatNoteBubblePlace[] = [
    { left: badge.right + GAP, top: clampTop(badge.top - 5), side: 'right' },
    { left: badge.left - GAP - bubble.width, top: clampTop(badge.top - 5), side: 'left' },
    { left: clampLeft(badge.left - 5), top: badge.bottom + GAP, side: 'below' },
    { left: clampLeft(badge.left - 5), top: badge.top - GAP - bubble.height, side: 'above' }
  ]
  const bar: Rect = {
    left: 0,
    top: viewport.height - toolbar,
    right: viewport.width,
    bottom: viewport.height
  }
  const cost = (option: NativeChatNoteBubblePlace): number => {
    const { left, top } = option
    const rect = { left, top, right: left + bubble.width, bottom: top + bubble.height }
    const outside = left < EDGE || left > maxLeft || top < minTop || top > maxTop ? 1_000_000 : 0
    return (
      outside +
      overlap(rect, badge) * 1000 +
      overlap(rect, bar) +
      Math.min(overlap(rect, about), 3000) * (mark.kind === 'box' ? 0.3 : 1) +
      (side && side !== option.side ? 300 : 0)
    )
  }
  const costs = options.map(cost)
  const best = options[costs.indexOf(Math.min(...costs))]!
  return { ...best, left: clampLeft(best.left), top: clampTop(best.top) }
}
