import { expect, it } from 'vitest'
import { estimateNativeChatTextLines } from './native-chat-row-height-estimate'
import { hasUnseenScrollWrite } from './use-native-chat-scroll-margin'

// Why: when an over-estimated row above the reader shrinks to its real height, the browser clamps
// scrollTop to the new end; treating that clamp as an unseen write skips compensation and snaps the reader back.
it('allows compensation when DOM scrollTop is clamped at the scroll end, and blocks genuine unseen writes', () => {
  // Clamped at the new end after an above-viewport shrink (offset 4880 > clamped scrollTop 4200 == max).
  expect(
    hasUnseenScrollWrite(4880, { scrollTop: 4200, scrollHeight: 5000, clientHeight: 800 })
  ).toBe(false)

  // Short list where scrollHeight <= clientHeight and scrollTop clamped to 0.
  expect(hasUnseenScrollWrite(200, { scrollTop: 0, scrollHeight: 600, clientHeight: 800 })).toBe(
    false
  )

  // Genuine unseen write upward mid-list (e.g. jump to top while max scrollTop is 5000).
  expect(hasUnseenScrollWrite(3000, { scrollTop: 0, scrollHeight: 5800, clientHeight: 800 })).toBe(
    true
  )

  // Genuine unseen write downward past the virtualizer offset.
  expect(
    hasUnseenScrollWrite(3000, { scrollTop: 5000, scrollHeight: 5800, clientHeight: 800 })
  ).toBe(true)

  // Missing element or within 1px tolerance is never an unseen write.
  expect(hasUnseenScrollWrite(1000, null)).toBe(false)
  expect(
    hasUnseenScrollWrite(1000, { scrollTop: 1001, scrollHeight: 5000, clientHeight: 800 })
  ).toBe(false)
})

it('accounts for wide glyphs when estimating mixed-script wrapping', () => {
  expect(estimateNativeChatTextLines('abcd한글', 6)).toBe(2)
})
