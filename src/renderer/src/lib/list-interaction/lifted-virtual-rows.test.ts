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

it('puts a list that stopped short at the top back where it was', () => {
  const scroller = document.createElement('div')
  const content = document.createElement('div')
  let top = 0
  content.getBoundingClientRect = () => new DOMRect(0, -top, 200, 200 * 48)
  Object.defineProperty(scroller, 'scrollTop', {
    get: () => top,
    set: (value: number) => {
      top = Math.max(0, value)
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these fields
  const virtualizer = {
    scrollElement: scroller,
    get scrollOffset() {
      return top
    },
    options: { count: 200 },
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
  rerender({ lifted: lift(0, 6) })
  rerender({ lifted: lift(0, 1, 6) })
  rerender({ lifted: lift(0, 6) })
  rerender({ lifted: NO_LIFTED_ROWS })
  expect(top).toBe(0)
  // Only 30 of row 0's 48 could be taken up.
  top = 30
  rerender({ lifted: lift(0) })
  expect(top).toBe(0)
  rerender({ lifted: NO_LIFTED_ROWS })
  expect(top).toBe(30)
  // Row 0 is on screen again once row 1, the first one before, has left.
  top = 60
  rerender({ lifted: lift(1) })
  expect(top).toBe(12)
  rerender({ lifted: NO_LIFTED_ROWS })
  expect(top).toBe(60)
})
