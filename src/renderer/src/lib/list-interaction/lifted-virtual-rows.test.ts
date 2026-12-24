// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import type { Virtualizer } from '@tanstack/react-virtual'
import { expect, it } from 'vitest'
import { getLiftedScrollTop, NO_LIFTED_ROWS, useLiftedRowsScroll } from './lifted-virtual-rows'

const lift = (...rows: number[]) => new Map(rows.map((row) => [String(row), 0]))
const scrollTopAfter = (before = NO_LIFTED_ROWS, after = NO_LIFTED_ROWS, scrollTop = 2400) =>
  getLiftedScrollTop({
    before,
    after,
    count: 200,
    getRowKey: String,
    getRowSize: () => 48,
    scrollTop,
    inset: 0
  })

it('makes up only for rows that leave above the first one on screen, and gives it back', () => {
  // Row 50 is the first on screen. Row 2 leaves above it; rows 52 and 54 leave below it.
  expect(scrollTopAfter(NO_LIFTED_ROWS, lift(2, 52, 54))).toBe(2352)
  expect(scrollTopAfter(lift(2, 52, 54), NO_LIFTED_ROWS, 2352)).toBe(2400)
  // When the top row itself leaves, the next one stays where it was.
  expect(scrollTopAfter(NO_LIFTED_ROWS, lift(50, 54))).toBe(2352)
  expect(scrollTopAfter(NO_LIFTED_ROWS, lift(150))).toBe(2400)
})

it.each([
  // Row 0 leaves above the top; row 1 is the first on screen.
  [
    0,
    [
      [0, 6],
      [0, 1, 6],
      [0, 6]
    ]
  ],
  [30, [[0]]],
  [60, [[1]]],
  // Near the end the shorter list also cuts the scroll off, before any scroll event says so.
  [450, [[0], [0, 19], [0]]]
])('puts a list scrolled to %i back after rows leave and return', (start, lifts) => {
  const scroller = document.createElement('div')
  const content = document.createElement('div')
  let top = start
  let rows = 20
  const clamped = () => Math.max(0, Math.min(top, rows * 48 - 480))
  Object.defineProperties(scroller, {
    clientHeight: { value: 480 },
    scrollHeight: { get: () => rows * 48 },
    scrollTop: {
      get: () => (top = clamped()),
      set: (value: number) => {
        top = value
      }
    }
  })
  content.getBoundingClientRect = () => new DOMRect(0, -clamped(), 200, rows * 48)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these fields
  const virtualizer = {
    scrollElement: scroller,
    scrollOffset: start,
    options: { count: 20 },
    itemSizeCache: new Map()
  } as unknown as Virtualizer<HTMLDivElement, Element>
  const { rerender } = renderHook(
    ({ lifted }) =>
      useLiftedRowsScroll({
        lifted,
        virtualizer,
        getContent: () => content,
        getRowKey: String,
        estimateSize: () => 48
      }),
    { initialProps: { lifted: NO_LIFTED_ROWS } }
  )
  for (const lifted of [...lifts.map((keys) => lift(...keys)), NO_LIFTED_ROWS]) {
    rows = 20 - lifted.size
    rerender({ lifted })
  }
  expect(scroller.scrollTop).toBe(start)
})
