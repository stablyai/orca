import { describe, expect, it } from 'vitest'
import {
  addToGridView,
  gridViewDropSides,
  insertIntoGridView,
  layoutGridView,
  numberGridViewCells,
  type GridViewColumns
} from './grid-view-layout'

describe('grid view layout', () => {
  it('fills four columns, then three cells per column, then refuses', () => {
    let columns: GridViewColumns = []
    for (let i = 1; i <= 12; i += 1) {
      columns = addToGridView(columns, `w${i}`)!
      expect(addToGridView(columns, `w${i}`)).toBe(columns)
    }
    expect(columns).toEqual([
      ['w1', 'w5', 'w6'],
      ['w2', 'w7', 'w8'],
      ['w3', 'w9', 'w10'],
      ['w4', 'w11', 'w12']
    ])
    expect(addToGridView(columns, 'w13')).toBeNull()
  })

  it('gives columns equal widths and cells in a column equal heights', () => {
    expect(layoutGridView([['a', 'b'], ['c']])).toEqual([
      { workspaceId: 'a', left: 0, top: 0, width: 0.5, height: 0.5 },
      { workspaceId: 'b', left: 0, top: 0.5, width: 0.5, height: 0.5 },
      { workspaceId: 'c', left: 0.5, top: 0, width: 0.5, height: 1 }
    ])
  })

  it('drops beside a cell: left/right add a column, top/bottom stack, existing cells move', () => {
    const columns: GridViewColumns = [['a'], ['b']]
    expect(insertIntoGridView(columns, 'c', 'b', 'left')).toEqual([['a'], ['c'], ['b']])
    expect(insertIntoGridView(columns, 'c', 'a', 'bottom')).toEqual([['a', 'c'], ['b']])
    expect(insertIntoGridView(columns, 'c', 'a', 'top')).toEqual([['c', 'a'], ['b']])
    expect(insertIntoGridView(columns, 'b', 'a', 'top')).toEqual([['b', 'a']])
    expect(insertIntoGridView(columns, 'a', 'a', 'left')).toBeNull()
  })

  it('hides drop sides at the limits', () => {
    const full: GridViewColumns = [['a', 'b', 'c'], ['d'], ['e'], ['f']]
    expect(gridViewDropSides(full, 'a')).toEqual([])
    expect(gridViewDropSides(full, 'd')).toEqual(['top', 'bottom'])
    expect(insertIntoGridView(full, 'x', 'a', 'bottom')).toBeNull()
    expect(insertIntoGridView(full, 'x', 'd', 'right')).toBeNull()
  })

  it('numbers cells row by row by their top edge (two left, one right: 1 top-left, 2 right, 3 bottom-left)', () => {
    const numbers = numberGridViewCells(layoutGridView([['tl', 'bl'], ['r']]))
    expect([...numbers]).toEqual([
      ['tl', 1],
      ['r', 2],
      ['bl', 3]
    ])
  })
})
