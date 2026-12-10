import { expect, it } from 'vitest'
import { sidebarGridCellMark } from './sidebar-grid-cell-mark'

// A | B over C: numbered row by row, left to right, as the cell headers and ⌥⌘1–9 are.
const columns = [['a', 'c'], ['b']]
const mark = (workspaceId: string, overrides: Partial<Parameters<typeof sidebarGridCellMark>[0]>) =>
  sidebarGridCellMark({
    gridViewAvailable: true,
    columns,
    activeWorkspaceId: 'a',
    workspaceId,
    unread: false,
    ...overrides
  })

it('marks each grid cell with its header number; the active one blue, an unread one green', () => {
  expect(mark('a', {})).toEqual({ number: 1, tone: 'active' })
  expect(mark('b', { unread: true })).toEqual({ number: 2, tone: 'unread' })
  expect(mark('c', {})).toEqual({ number: 3, tone: 'plain' })
})

it('an unread active cell is blue: being active is what reads it', () => {
  expect(mark('a', { unread: true })).toEqual({ number: 1, tone: 'active' })
})

it('marks nothing outside the grid, with no grid, or with the grid view off', () => {
  expect(mark('elsewhere', {})).toBeNull()
  expect(mark('a', { columns: [] })).toBeNull()
  expect(mark('a', { gridViewAvailable: false })).toBeNull()
})
