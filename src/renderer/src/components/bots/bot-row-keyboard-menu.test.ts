import { expect, it } from 'vitest'
import { keyboardMenuPoint } from './bot-row-keyboard-menu'

const row = { left: 30, top: 324, bottom: 372 }
const menu = { width: 208, height: 92 }

it('opens the keyboard menu under its row while it fits there', () => {
  expect(keyboardMenuPoint(row, menu, { width: 1280, height: 900 })).toEqual({ x: 30, y: 372 })
  expect(keyboardMenuPoint(row, menu, { width: 1280, height: 372 + 92 + 8 }).y).toBe(372)
})

it('opens the keyboard menu just above its row when it would not fit under it', () => {
  const { y } = keyboardMenuPoint(row, menu, { width: 1280, height: 376 })
  expect(y).toBe(324 - 92)
  // Its bottom meets the row's top: the row it acts on stays in view.
  expect(y + menu.height).toBeLessThanOrEqual(row.top)
})

it('opens a short menu above too, rather than over the row', () => {
  expect(keyboardMenuPoint(row, { width: 208, height: 36 }, { width: 1280, height: 400 }).y).toBe(
    324 - 36
  )
})

it('falls back to under the row when it fits neither way', () => {
  const short = { left: 30, top: 40, bottom: 88 }
  expect(
    keyboardMenuPoint(short, { width: 208, height: 300 }, { width: 1280, height: 320 }).y
  ).toBe(88)
})

it('pulls the menu in from the window right edge, never past the left one', () => {
  // A row 142 px in from the left of a 344 px window: a 208 px menu would end at 350.
  const panelRow = { left: 142, top: 100, bottom: 128 }
  const { x } = keyboardMenuPoint(panelRow, menu, { width: 344, height: 900 })
  // Radix opens it 2 px right of the point: its right edge lands 8 px inside the window.
  expect(x).toBe(344 - 208 - 8 - 2)
  expect(x + 2 + menu.width).toBe(344 - 8)
  expect(
    keyboardMenuPoint(panelRow, { width: 400, height: 92 }, { width: 344, height: 900 }).x
  ).toBe(8)
})
