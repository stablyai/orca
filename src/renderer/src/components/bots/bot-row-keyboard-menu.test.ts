import { expect, it } from 'vitest'
import { keyboardMenuTop } from './bot-row-keyboard-menu'

const row = { top: 324, bottom: 372 }

it('opens the keyboard menu under its row while it fits there', () => {
  expect(keyboardMenuTop(row, 92, 900)).toBe(372)
  expect(keyboardMenuTop(row, 92, 372 + 92 + 8)).toBe(372)
})

it('opens the keyboard menu just above its row when it would not fit under it', () => {
  const top = keyboardMenuTop(row, 92, 376)
  expect(top).toBe(324 - 92)
  // Its bottom meets the row's top: the row it acts on stays in view.
  expect(top + 92).toBeLessThanOrEqual(row.top)
})

it('opens a short menu above too, rather than over the row', () => {
  expect(keyboardMenuTop(row, 36, 400)).toBe(324 - 36)
})

it('falls back to under the row when it fits neither way', () => {
  expect(keyboardMenuTop({ top: 40, bottom: 88 }, 300, 320)).toBe(88)
})
