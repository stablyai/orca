// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { createMobileNativeChatSpacerSlack } from './use-mobile-native-chat-spacer-slack'

/** Rows and the spacer below them; a drawn row takes its 100px estimate out of the spacer. */
function chat(undrawn: number) {
  const box = document.createElement('div')
  let spacer = undrawn * 100
  const heights = new Map<Element, number>()
  const bottomOf = (row: Element) => {
    let y = 0
    for (const child of box.children) {
      y += heights.get(child)!
      if (child === row) {
        break
      }
    }
    return y
  }
  const draw = (height: number) => {
    const row = document.createElement('div')
    heights.set(row, height)
    row.getBoundingClientRect = () => new DOMRect(0, 0, 320, bottomOf(row))
    box.append(row)
  }
  box.getBoundingClientRect = () => new DOMRect(0, 0, 320, bottomOf(box.lastElementChild!))
  draw(300)
  const reading = box.firstElementChild!
  const slack = createMobileNativeChatSpacerSlack()
  slack.layout(box, spacer, true)
  // The scroll is measured from the end, so this is what keeps the reader's row still.
  const belowReader = () =>
    bottomOf(box.lastElementChild!) -
    bottomOf(reading) +
    (Number.parseFloat(box.style.marginBottom) || 0) +
    spacer
  return {
    slack,
    drawNext: (height: number) => {
      const before = belowReader()
      draw(height)
      spacer -= 100
      slack.reserve(spacer)
      // Any shorter, even before the row is measured, and the browser clamps a reader near the top.
      expect(belowReader()).toBeGreaterThanOrEqual(before)
      return slack.layout(box, spacer, true)
    },
    belowReader
  }
}

it('keeps the height below a moving reader while drawn rows differ from their estimates', () => {
  const { slack, drawNext, belowReader } = chat(4)
  expect(drawNext(260)).toBe(false)
  expect(belowReader()).toBe(400)
  expect(drawNext(30)).toBe(false)
  expect(belowReader()).toBe(400)
  // 150px more than the spacer has left: the scroll has to move instead.
  expect(drawNext(240)).toBe(true)
  expect(belowReader()).toBe(260 + 30 + 240 + 100)

  expect(drawNext(20)).toBe(false)
  expect(belowReader()).toBe(260 + 30 + 240 + 100)
  // All rows are drawn, so the 80px left below them is past the chat's real end.
  let scrollTop = -81
  // A pinned message's room keeps the chat at least 600px tall.
  const s = {
    get scrollTop() {
      return scrollTop
    },
    set scrollTop(to) {
      scrollTop = to
    },
    get scrollHeight() {
      return Math.max(600, belowReader())
    }
  }
  const write = (_: typeof s, to: number) => {
    scrollTop = Math.min(0, to)
  }
  slack.landAtEnd(s, write)
  expect(scrollTop).toBe(-81)
  scrollTop = -80
  slack.landAtEnd(s, write)
  expect(belowReader()).toBe(260 + 30 + 240 + 20)
  // 630px became 600px, not 550px: the reader is still 50px from the end.
  expect(scrollTop).toBe(-50)
})
