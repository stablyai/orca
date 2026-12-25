import { expect, it } from 'vitest'
import { readerGestureLeavesEnd, type ScrollGeometry } from './native-chat-autoscroll'

const atEnd: ScrollGeometry = { scrollTop: 2500, scrollHeight: 3000, clientHeight: 500 }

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
