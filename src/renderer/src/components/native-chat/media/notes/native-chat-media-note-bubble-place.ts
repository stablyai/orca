import { MEDIA_VIEWER_PAN_INSETS } from './native-chat-media-viewer-insets'
import type { NativeChatNoteMark } from './native-chat-media-notes'

type Size = { width: number; height: number }
type Place = { left: number; top: number }
export type NativeChatMediaView = {
  size: Size
  scale: number
  offset: { x: number; y: number }
}

/** Space between a number and its note, and the least kept to the window's edges. */
const GAP = 9
const EDGE = 12

/** Puts a note right beside its number, inside the window and above the toolbar: on the first side
 *  with room, those that leave the marked spot in view first. */
export function nativeChatNoteBubblePlace({
  mark,
  view,
  viewport,
  bubble,
  toolbar
}: {
  mark: NativeChatNoteMark
  /** Null when the media isn't laid out: the note goes in the middle. */
  view: NativeChatMediaView | null
  viewport: Size
  bubble: Size
  toolbar: number
}): Place {
  const maxLeft = Math.max(EDGE, viewport.width - EDGE - bubble.width)
  const minTop = MEDIA_VIEWER_PAN_INSETS.top + 8
  const maxTop = Math.max(minTop, viewport.height - toolbar - bubble.height)
  if (!view) {
    return { left: maxLeft / 2, top: (minTop + maxTop) / 2 }
  }
  const box = mark.kind === 'box'
  // The number's own 20px square, as NativeChatMediaMarks draws it.
  const x = view.offset.x + mark.x * view.size.width * view.scale + (box ? -8 : 2)
  const y = view.offset.y + mark.y * view.size.height * view.scale + (box ? -8 : -24)
  const level = Math.min(maxTop, Math.max(minTop, y - 5))
  const along = Math.min(maxLeft, Math.max(EDGE, x - 5))
  const right = { left: x + 20 + GAP, top: level }
  const left = { left: x - GAP - bubble.width, top: level }
  const above = { left: along, top: y - GAP - bubble.height }
  const below = { left: along, top: y + 20 + GAP }
  const fitting = (box ? [above, left, right, below] : [right, above, left, below]).find(
    (place) =>
      place.left >= EDGE && place.left <= maxLeft && place.top >= minTop && place.top <= maxTop
  )
  // With room on no side, over the toolbar rather than over the number.
  const lowest = viewport.height - EDGE - bubble.height
  return fitting ?? { left: along, top: Math.max(minTop, Math.min(lowest, below.top)) }
}
