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
  expect(mark('a', {})).toEqual({ number: 1, tone: 'active', active: true })
  expect(mark('b', { unread: true })).toEqual({ number: 2, tone: 'unread', active: false })
  expect(mark('c', {})).toEqual({ number: 3, tone: 'plain', active: false })
})

it('the active cell stays green while a background tab of it is unread, and keeps its frame', () => {
  // Making the cell active reads only the tabs it shows; an unread tab behind another stays unread.
  expect(mark('a', { unread: true })).toEqual({ number: 1, tone: 'unread', active: true })
})

it('marks nothing outside the grid, with no grid, or with the grid view off', () => {
  expect(mark('elsewhere', {})).toBeNull()
  expect(mark('a', { columns: [] })).toBeNull()
  expect(mark('a', { gridViewAvailable: false })).toBeNull()
})

it('a row on another host than the cell is not marked', () => {
  // The SSH copy of `a` is the cell; the local row with the same ID is not.
  expect(mark('a', { rowHost: 'local', cellHost: 'ssh:box' })).toBeNull()
  expect(mark('a', { rowHost: 'ssh:box', cellHost: 'ssh:box' })).toEqual({
    number: 1,
    tone: 'active',
    active: true
  })
})
