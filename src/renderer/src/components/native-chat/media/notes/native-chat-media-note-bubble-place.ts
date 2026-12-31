import { useEffect, useRef } from 'react'
import type { PanZoomViewport } from '@/components/editor/viewer-viewport/use-pan-zoom-viewport'
import { MEDIA_VIEWER_PAN_INSETS } from './native-chat-media-viewer-insets'
import type { NativeChatMediaNote, NativeChatNoteMark } from './native-chat-media-notes'

/** The viewer's parts as laid out, all from the viewport's top left corner. */
type Stage = {
  width: number
  height: number
  /** Where the toolbar and whatever line is with it begin. */
  toolbar: number
  /** The picture, or null when it isn't shown. */
  picture: { left: number; top: number; width: number; height: number } | null
  /** The note's number, or null while it isn't drawn (a video still moving to its frame). */
  badge: { left: number; top: number; width: number } | null
}
type Place = { left: number; top: number }

/** Space between a number and its note, and the least kept to the window's edges. */
const GAP = 9
const EDGE = 12
const MIN_TOP = MEDIA_VIEWER_PAN_INSETS.top + 8

const viewportOf = (inside: HTMLElement): HTMLElement | null =>
  inside.closest<HTMLElement>('[data-native-chat-media-viewport]') ??
  inside.parentElement?.querySelector<HTMLElement>('[data-native-chat-media-viewport]') ??
  null

export const nativeChatNoteNumber = (viewport: HTMLElement, id: string): HTMLElement | null =>
  viewport.querySelector<HTMLElement>(`[data-native-chat-note="${CSS.escape(id)}"]`)

function readStage(viewport: HTMLElement, id: string): Stage {
  const { left, top, width, height } = viewport.getBoundingClientRect()
  const picture = viewport.querySelector('[data-native-chat-note-layer]')?.getBoundingClientRect()
  const toolbar = viewport.parentElement
    ?.querySelector('[data-native-chat-media-dock] > :not([aria-hidden])')
    ?.getBoundingClientRect()
  const badge = nativeChatNoteNumber(viewport, id)?.getBoundingClientRect()
  return {
    width,
    height,
    badge: badge ? { left: badge.left - left, top: badge.top - top, width: badge.width } : null,
    toolbar: toolbar ? toolbar.top - top : height - MEDIA_VIEWER_PAN_INSETS.bottom,
    picture: picture
      ? {
          left: picture.left - left,
          top: picture.top - top,
          width: picture.width,
          height: picture.height
        }
      : null
  }
}

/** Beside the number, inside the window and above the toolbar: on the first side with room, those
 *  that leave the marked spot in view first. */
function besideNumber(
  mark: NativeChatNoteMark,
  { width, height, toolbar, picture, badge }: Stage,
  box: { width: number; height: number }
): Place {
  const maxLeft = Math.max(EDGE, width - EDGE - box.width)
  const maxTop = Math.max(MIN_TOP, toolbar - box.height)
  if (!picture) {
    return { left: maxLeft / 2, top: (MIN_TOP + maxTop) / 2 }
  }
  const boxed = mark.kind === 'box'
  const x = badge?.left ?? picture.left + mark.x * picture.width
  const y = badge?.top ?? picture.top + mark.y * picture.height - 24
  const level = Math.min(maxTop, Math.max(MIN_TOP, y - 5))
  const along = Math.min(maxLeft, Math.max(EDGE, x - 5))
  const right = { left: x + (badge?.width ?? 20) + GAP, top: level }
  const left = { left: x - GAP - box.width, top: level }
  const above = { left: along, top: y - GAP - box.height }
  const below = { left: along, top: y + 20 + GAP }
  const fitting = (boxed ? [above, left, right, below] : [right, above, left, below]).find(
    (place) =>
      place.left >= EDGE && place.left <= maxLeft && place.top >= MIN_TOP && place.top <= maxTop
  )
  // With room on no side, over the toolbar rather than over the number.
  const lowest = height - EDGE - box.height
  return fitting ?? { left: along, top: Math.max(MIN_TOP, Math.min(lowest, below.top)) }
}

/** Puts a note's box beside its number, straight on the element, so pointing and typing render
 *  nothing twice. `--note-room` is the height its words may take in a low window. */
export function placeNativeChatNoteBox(
  box: HTMLElement,
  { id, mark }: Pick<NativeChatMediaNote, 'id' | 'mark'>
): void {
  const viewport = viewportOf(box)
  if (!viewport) {
    return
  }
  const stage = readStage(viewport, id)
  // Less this box's own edges and row of buttons.
  box.style.setProperty('--note-room', `${Math.max(20, stage.toolbar - MIN_TOP - 48)}px`)
  const place = besideNumber(mark, stage, { width: box.offsetWidth, height: box.offsetHeight })
  // Inside the picture, places count from the picture's corner.
  const origin = viewport.contains(box) ? stage.picture : null
  box.style.left = `${place.left - (origin?.left ?? 0)}px`
  box.style.top = `${place.top - (origin?.top ?? 0)}px`
}

/** Pans a picture larger than the room between the bars until the mark is in view, moving only the way it is out,
 *  through the viewport's own wheel handling, which keeps the picture in bounds. */
export function showNativeChatNoteMark(
  inside: HTMLElement,
  { id, mark }: Pick<NativeChatMediaNote, 'id' | 'mark'>
): void {
  const viewport = viewportOf(inside)
  if (!viewport) {
    return
  }
  // Focus on a number out of view scrolls the clipped viewport itself, which would shift it all.
  viewport.scrollTo(0, 0)
  const { width, height, toolbar, picture } = readStage(viewport, id)
  const { top, bottom } = MEDIA_VIEWER_PAN_INSETS
  if (!picture || (picture.width <= width && picture.height <= height - top - bottom)) {
    return
  }
  const x = picture.left + mark.x * picture.width
  const y = picture.top + mark.y * picture.height
  // A pin's number is up to 24px above and right of its spot, a box's 8px above and left.
  const deltaX = x < EDGE || x > width - EDGE - 24 ? x - width / 2 : 0
  const deltaY = y < MIN_TOP + 24 || y > toolbar ? y - (MIN_TOP + toolbar) / 2 : 0
  if (deltaX || deltaY) {
    viewport.dispatchEvent(new WheelEvent('wheel', { deltaX, deltaY, cancelable: true }))
  }
}

/** Brings a note into view once when it opens. Closing the list resizes the viewport at once, but the
 *  picture is laid out for the new size, and its wheel handling with it, on a later render. So this
 *  waits until both sizes agree, and is called after `usePanZoomViewport`, whose effects must have
 *  run. */
export function useShowOpenNativeChatNote(
  note: NativeChatMediaNote | null,
  { canvas, viewport }: Pick<PanZoomViewport, 'canvas' | 'viewport'>
): void {
  const shown = useRef<string | null>(null)
  useEffect(() => {
    if (!note) {
      shown.current = null
    } else if (
      shown.current !== note.id &&
      canvas &&
      canvas.clientWidth === viewport?.width &&
      canvas.clientHeight === viewport.height
    ) {
      shown.current = note.id
      showNativeChatNoteMark(canvas, note)
    }
  }, [canvas, note, viewport])
}
