export type ScrollGeometry = {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

export function geometryOf(element: HTMLElement): ScrollGeometry {
  return {
    scrollTop: element.scrollTop,
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight
  }
}

export function hasMeasurableViewport(element: HTMLElement | null): element is HTMLElement {
  return element !== null && element.clientHeight > 0
}

/** Hide the jump affordance while the latest output is still nearby. */
const NATIVE_CHAT_BOTTOM_THRESHOLD_PX = 48

export function distanceFromBottom(geometry: ScrollGeometry): number {
  return Math.max(0, geometry.scrollHeight - geometry.clientHeight - geometry.scrollTop)
}

export function isNearBottom(
  geometry: ScrollGeometry,
  threshold: number = NATIVE_CHAT_BOTTOM_THRESHOLD_PX
): boolean {
  return distanceFromBottom(geometry) <= threshold
}

/** Offer a jump only to detached readers with content still below the viewport. */
export function shouldShowJumpToLatest(
  isStuckToBottom: boolean,
  geometry: ScrollGeometry,
  threshold: number = NATIVE_CHAT_BOTTOM_THRESHOLD_PX
): boolean {
  if (isStuckToBottom) {
    return false
  }
  return distanceFromBottom(geometry) > threshold
}

/** Allow bottom rounding noise without following a reader who moved up a line. */
export const NATIVE_CHAT_FOLLOW_REARM_PX = 4

type FollowIntent = {
  following: boolean
  /** Whether the scroll event matches an offset the application registered. */
  programmatic: boolean
  geometry: ScrollGeometry
  /** Scroll geometry before this scroll event, when known. */
  previous: ScrollGeometry | null
  /** Distance from the end at the previous scroll event. */
  previousDistanceFromEnd: number
  /** A pending jump can shrink/clamp onto the end as rows measure; that does not mean the reader arrived. */
  settling: boolean
}

/** Upward non-programmatic scrolls with unchanged extent detach; detached views rearm while closing on the tail. */
export function nextFollowingEnd(intent: FollowIntent): boolean {
  if (intent.programmatic || intent.settling) {
    return intent.following
  }
  if (intent.following) {
    const { previous, geometry } = intent
    if (
      previous &&
      previous.scrollHeight === geometry.scrollHeight &&
      previous.clientHeight === geometry.clientHeight &&
      geometry.scrollTop < previous.scrollTop &&
      !isNearBottom(geometry, NATIVE_CHAT_FOLLOW_REARM_PX)
    ) {
      return false
    }
    return true
  }
  // The browser also scrolls when a taller viewport or shorter page clamps the offset.
  const { previous, geometry } = intent
  if (
    previous &&
    (geometry.clientHeight !== previous.clientHeight ||
      geometry.scrollHeight < previous.scrollHeight ||
      geometry.scrollTop <= previous.scrollTop)
  ) {
    return false
  }
  if (distanceFromBottom(intent.geometry) > intent.previousDistanceFromEnd) {
    return false
  }
  return isNearBottom(intent.geometry, NATIVE_CHAT_FOLLOW_REARM_PX)
}

/** A reader input that can move the transcript, reduced to what decides following. */
export type ReaderGesture =
  | { kind: 'wheel'; deltaY: number; zoom: boolean }
  | { kind: 'touch-drag'; deltaY?: number }
  | { kind: 'scrollbar-press' }
  | { kind: 'content-press' }
  | { kind: 'key'; key: string; shift?: boolean }

const KEYS_AWAY_FROM_END = new Set(['PageUp', 'Home', 'ArrowUp'])
const KEYS_TOWARD_END = new Set(['PageDown', 'End', 'ArrowDown'])

/** Modified chords belong to app and platform shortcuts; Shift+Space is the one modified page key. */
export function isModifiedScrollKey(
  event: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>
): boolean {
  return event.altKey || event.ctrlKey || event.metaKey || (event.shiftKey && event.key !== ' ')
}

/** The direction a gesture scrolls: -1 up, 1 down, 0 when it does not scroll. */
export function readerGestureDirection(gesture: ReaderGesture): -1 | 0 | 1 {
  if (gesture.kind === 'wheel') {
    return gesture.zoom || gesture.deltaY === 0 ? 0 : gesture.deltaY < 0 ? -1 : 1
  }
  if (gesture.kind === 'touch-drag') {
    return !gesture.deltaY ? 0 : gesture.deltaY < 0 ? -1 : 1
  }
  if (gesture.kind === 'key') {
    if (gesture.key === ' ') {
      return gesture.shift ? -1 : 1
    }
    return KEYS_AWAY_FROM_END.has(gesture.key) ? -1 : KEYS_TOWARD_END.has(gesture.key) ? 1 : 0
  }
  return 0
}

/** Gestures that cannot leave the tail must not strand a following view without a scroll event. */
export function readerGestureLeavesEnd(gesture: ReaderGesture, geometry: ScrollGeometry): boolean {
  const contentAbove = geometry.scrollTop > 0
  const awayFromEnd = !isNearBottom(geometry, NATIVE_CHAT_FOLLOW_REARM_PX)
  switch (gesture.kind) {
    case 'wheel':
      return readerGestureDirection(gesture) < 0 && contentAbove
    // A press or touch has no direction yet; movement ends following once it leaves the end.
    case 'scrollbar-press':
    case 'touch-drag':
    case 'content-press':
      return awayFromEnd
    case 'key': {
      const direction = readerGestureDirection(gesture)
      return direction < 0 ? contentAbove : direction > 0 && awayFromEnd
    }
  }
}
