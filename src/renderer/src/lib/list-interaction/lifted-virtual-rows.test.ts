import { expect, it } from 'vitest'
import { getLiftedScrollTop, NO_LIFTED_ROWS } from './lifted-virtual-rows'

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
