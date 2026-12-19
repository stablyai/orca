import { expect, it } from 'vitest'
import {
  nextFollowingEnd,
  readerGestureLeavesEnd,
  type ScrollGeometry
} from './native-chat-autoscroll'

const atEnd: ScrollGeometry = { scrollTop: 2500, scrollHeight: 3000, clientHeight: 500 }

// Why: browser-driven upward scrolls (selection autoscroll, focus reveal) fire without a wheel/key
// gesture; staying in follow-end lets the next resize tick snap the viewport back to the bottom.
it('detaches follow-end on an unmarked upward scroll with unchanged extent, and preserves it otherwise', () => {
  const movedUp: ScrollGeometry = { scrollTop: 2476, scrollHeight: 3000, clientHeight: 500 }

  expect(
    nextFollowingEnd({
      following: true,
      programmatic: false,
      geometry: movedUp,
      previous: atEnd,
      previousDistanceFromEnd: 0,
      settling: false
    })
  ).toBe(false)

  // Programmatic writes, settling jumps, null previous, near-end rounding, and extent changes stay pinned.
  expect(
    nextFollowingEnd({
      following: true,
      programmatic: true,
      geometry: movedUp,
      previous: atEnd,
      previousDistanceFromEnd: 0,
      settling: false
    })
  ).toBe(true)
  expect(
    nextFollowingEnd({
      following: true,
      programmatic: false,
      geometry: movedUp,
      previous: atEnd,
      previousDistanceFromEnd: 0,
      settling: true
    })
  ).toBe(true)
  expect(
    nextFollowingEnd({
      following: true,
      programmatic: false,
      geometry: movedUp,
      previous: null,
      previousDistanceFromEnd: 0,
      settling: false
    })
  ).toBe(true)
  expect(
    nextFollowingEnd({
      following: true,
      programmatic: false,
      geometry: { scrollTop: 2497, scrollHeight: 3000, clientHeight: 500 },
      previous: atEnd,
      previousDistanceFromEnd: 0,
      settling: false
    })
  ).toBe(true)
  expect(
    nextFollowingEnd({
      following: true,
      programmatic: false,
      geometry: { scrollTop: 2400, scrollHeight: 2900, clientHeight: 500 },
      previous: atEnd,
      previousDistanceFromEnd: 0,
      settling: false
    })
  ).toBe(true)
  expect(
    nextFollowingEnd({
      following: true,
      programmatic: false,
      geometry: { scrollTop: 2400, scrollHeight: 3000, clientHeight: 600 },
      previous: atEnd,
      previousDistanceFromEnd: 0,
      settling: false
    })
  ).toBe(true)
})

// Why: middle-click autoscroll has no wheel event of its own, so it reports one synthetic wheel
// gesture on its first directional frame; an upward wheel from the end must detach exactly like
// a real wheel, even while streaming rows change the extent between scroll events.
it('detaches follow-end on an upward wheel gesture from the end, but not downward or at the top', () => {
  expect(readerGestureLeavesEnd({ kind: 'wheel', deltaY: -100, zoom: false }, atEnd)).toBe(true)
  expect(readerGestureLeavesEnd({ kind: 'wheel', deltaY: 100, zoom: false }, atEnd)).toBe(false)
  expect(
    readerGestureLeavesEnd(
      { kind: 'wheel', deltaY: -100, zoom: false },
      { scrollTop: 0, scrollHeight: 3000, clientHeight: 500 }
    )
  ).toBe(false)
})

it('keeps following on a scrollbar-box press at the end and detaches only once away from the end', () => {
  expect(readerGestureLeavesEnd({ kind: 'scrollbar-press' }, atEnd)).toBe(false)
  expect(
    readerGestureLeavesEnd(
      { kind: 'scrollbar-press' },
      { scrollTop: 2496, scrollHeight: 3000, clientHeight: 500 }
    )
  ).toBe(false)
  expect(
    readerGestureLeavesEnd(
      { kind: 'scrollbar-press' },
      { scrollTop: 2495, scrollHeight: 3000, clientHeight: 500 }
    )
  ).toBe(true)
})
