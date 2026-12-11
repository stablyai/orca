import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const activated: string[] = []
vi.mock('./grid-view-activation', () => ({
  activateGridCell: (id: string) => activated.push(id)
}))

import { useAppStore } from '@/store'
import { CLOSED, gridViewStore } from './grid-view-core-store'
import {
  activateGridCellFromFocus,
  isCellNavigationInput,
  noteGridUserInput
} from './grid-view-focus-activation'

beforeEach(() => {
  activated.length = 0
  vi.restoreAllMocks()
  useAppStore.setState({ activeWorktreeId: 'a' })
  gridViewStore.setState({ columns: [['a'], ['b']], focused: false })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

it('focus that moves into another cell by itself does not make it active', () => {
  noteGridUserInput(0)
  expect(activateGridCellFromFocus('b', 5000)).toBe(false)
  expect(activated).toEqual([])
  expect(console.warn).toHaveBeenCalledOnce()
})

it('focus right after a press or key (a click, Tab) makes the cell active', () => {
  noteGridUserInput(5000)
  expect(activateGridCellFromFocus('b', 5300)).toBe(true)
  expect(activated).toEqual(['b'])
})

it('focus inside the active cell changes nothing and is not reported', () => {
  noteGridUserInput(0)
  expect(activateGridCellFromFocus('a', 5000)).toBe(true)
  expect(activated).toEqual([])
  expect(console.warn).not.toHaveBeenCalled()
})

it('outside a grid on screen, focus is not gated or reported', () => {
  gridViewStore.setState({ columns: [], focused: false })
  noteGridUserInput(0)
  expect(activateGridCellFromFocus('b', 5000)).toBe(true)
  expect(activated).toEqual([])
  expect(console.warn).not.toHaveBeenCalled()
})

// Shared-worker files keep module state: leave the grid closed for the next file.
afterEach(() => {
  gridViewStore.setState(CLOSED, true)
})

it('only a press or Tab authorises focus into another cell; typing does not', () => {
  expect(isCellNavigationInput({ type: 'pointerdown', isTrusted: true })).toBe(true)
  expect(isCellNavigationInput({ type: 'keydown', isTrusted: true, key: 'Tab' })).toBe(true)
  expect(isCellNavigationInput({ type: 'keydown', isTrusted: true, key: 'a' })).toBe(false)
  expect(isCellNavigationInput({ type: 'keydown', isTrusted: false, key: 'Tab' })).toBe(false)
})

it('a press in one cell does not let another cell’s late focus take over; Tab still may', () => {
  // A press in cell a (already active), then b's pending editor focus arrives within the second.
  noteGridUserInput(5000, { cell: 'a' })
  expect(activateGridCellFromFocus('b', 5300)).toBe(false)
  expect(activated).toEqual([])
  // A press in b itself, or Tab, is a move into b.
  noteGridUserInput(5000, { cell: 'b' })
  expect(activateGridCellFromFocus('b', 5300)).toBe(true)
  noteGridUserInput(6000)
  expect(activateGridCellFromFocus('b', 6300)).toBe(true)
  expect(activated).toEqual(['b', 'b'])
})
