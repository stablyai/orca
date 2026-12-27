import { MEDIA_VIEWER_PAN_INSETS } from './native-chat-media-viewer-insets'
import type { NativeChatNoteMark } from './native-chat-media-notes'

type Size = { width: number; height: number }
type Place = { left: number; top: number; side: string }
export type NativeChatMediaView = {
  size: Size
  scale: number
  offset: { x: number; y: number }
}

/** Space between a number and its note, and the least kept to the window's edges. */
const GAP = 9
const EDGE = 12

/** Puts a note right beside its number, inside the window and above the toolbar: on the first side
 *  with room, those that leave the marked spot in view first. `side`, where it is now, is kept
 *  while it fits, so typing never makes it jump. */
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
}): Place {
  const maxLeft = Math.max(EDGE, viewport.width - EDGE - bubble.width)
  const minTop = MEDIA_VIEWER_PAN_INSETS.top + 8
  const maxTop = Math.max(minTop, viewport.height - toolbar - bubble.height)
  const inside = (place: Place): Place => ({
    ...place,
    left: Math.min(maxLeft, Math.max(EDGE, place.left)),
    top: Math.min(maxTop, Math.max(minTop, place.top))
  })
  if (!view) {
    return inside({
      left: (viewport.width - bubble.width) / 2,
      top: (viewport.height - bubble.height) / 2,
      side: 'middle'
    })
  }
  const box = mark.kind === 'box'
  // The number's own 20px square, as NativeChatMediaMarks draws it.
  const x = view.offset.x + mark.x * view.size.width * view.scale + (box ? -8 : 2)
  const y = view.offset.y + mark.y * view.size.height * view.scale + (box ? -8 : -24)
  const { top: level } = inside({ left: x, top: y - 5, side: '' })
  const { left: along } = inside({ left: x - 5, top: y, side: '' })
  const right: Place = { left: x + 20 + GAP, top: level, side: 'right' }
  const left: Place = { left: x - GAP - bubble.width, top: level, side: 'left' }
  const above: Place = { left: along, top: y - GAP - bubble.height, side: 'above' }
  const below: Place = { left: along, top: y + 20 + GAP, side: 'below' }
  const fitting = (box ? [above, left, right, below] : [right, above, left, below]).filter(
    (place) =>
      place.left >= EDGE && place.left <= maxLeft && place.top >= minTop && place.top <= maxTop
  )
  return fitting.find((place) => place.side === side) ?? fitting[0] ?? inside(below)
}
