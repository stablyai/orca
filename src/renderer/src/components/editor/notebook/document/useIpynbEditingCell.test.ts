import { describe, expect, it } from 'vitest'
import type { editor } from 'monaco-editor'
import { parseIpynb, type IpynbCellKind, type ParsedIpynb } from '@/lib/editor/notebook/ipynb-parse'
import { followIpynbEditingCell, type IpynbEditingCell } from './useIpynbEditingCell'

type CellSpec = string | { source: string; kind?: IpynbCellKind; id?: string }

function notebook(cells: CellSpec[]): ParsedIpynb {
  return parseIpynb(
    JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {},
      cells: cells.map((spec) => {
        const { source, kind = 'code', id } = typeof spec === 'string' ? { source: spec } : spec
        return {
          ...(id === undefined ? {} : { id }),
          cell_type: kind,
          metadata: {},
          source: [source],
          ...(kind === 'code' ? { outputs: [], execution_count: null } : {})
        }
      })
    })
  )
}

const savedViewState = {
  cursorState: [
    {
      inSelectionMode: false,
      selectionStart: { lineNumber: 1, column: 4 },
      position: { lineNumber: 1, column: 4 }
    }
  ],
  viewState: {
    scrollLeft: 0,
    firstPosition: { lineNumber: 1, column: 1 },
    firstPositionDeltaTop: 0
  },
  contributionsState: {}
} as unknown as editor.ICodeEditorViewState

describe('followIpynbEditingCell', () => {
  it('keeps an ID-less cell separate from explicit-ID lookalikes while following shifts above', () => {
    const earlier = notebook(['c = 1', 'x = 1', { id: 'cell-b', source: 'x = 1' }])
    const sameSlot = notebook([{ id: 'cell-b', source: 'x = 1' }, 'x = 1', 'c = 1'])
    const shifted = notebook([{ id: 'cell-b', source: 'x = 1' }, 'c = 1', 'x = 1'])
    const editing: IpynbEditingCell = { key: '1:code' }

    expect(followIpynbEditingCell(editing, earlier, sameSlot, savedViewState)).toBe(editing)
    expect(followIpynbEditingCell(editing, earlier, shifted, savedViewState)).toEqual({
      key: '2:code',
      viewState: savedViewState
    })

    const earlierMd = notebook([
      { kind: 'markdown', source: '# C' },
      { kind: 'markdown', source: '# X' },
      { id: 'md-b', kind: 'markdown', source: '# X' }
    ])
    const latestMd = notebook([
      { id: 'md-b', kind: 'markdown', source: '# X' },
      { kind: 'markdown', source: '# X' },
      { kind: 'markdown', source: '# C' }
    ])
    const editingMd: IpynbEditingCell = { key: '1:markdown' }
    expect(followIpynbEditingCell(editingMd, earlierMd, latestMd, savedViewState)).toBe(editingMd)

    // Guard #103410 add/remove-above continuity and viewState preservation.
    const base = notebook(['a = 1', 'b = 2'])
    const addedAbove = notebook(['new = 0', 'a = 1', 'b = 2'])
    expect(followIpynbEditingCell({ key: '1:code' }, base, addedAbove, savedViewState)).toEqual({
      key: '2:code',
      viewState: savedViewState
    })
    expect(followIpynbEditingCell({ key: '2:code' }, addedAbove, base, savedViewState)).toEqual({
      key: '1:code',
      viewState: savedViewState
    })
    expect(
      followIpynbEditingCell(
        { key: '1:code' },
        notebook(['a = 1', 'b = 2', 'c = 3']),
        notebook(['new = 0', 'a = 1', 'b = 2', 'c = 30']),
        savedViewState
      )
    ).toEqual({ key: '2:code', viewState: savedViewState })
  })

  it('keeps the first duplicate open and closes the second when one adjacent duplicate is deleted', () => {
    const earlier = notebook(['dup = 1', 'dup = 1', 'end = 2'])
    const latest = notebook(['dup = 1', 'end = 2'])
    const first: IpynbEditingCell = { key: '0:code' }

    expect(followIpynbEditingCell(first, earlier, latest, savedViewState)).toBe(first)
    expect(followIpynbEditingCell({ key: '1:code' }, earlier, latest, savedViewState)).toBeNull()
  })

  it('follows a surviving suffix twin around a pivot and closes ambiguous middle twins', () => {
    const aroundPivot = notebook(['dup = 1', 'pivot = 0', 'dup = 1'])
    const prefixDeleted = notebook(['pivot = 0', 'dup = 1'])
    const middleReordered = notebook(['pivot = 0', 'dup = 1', 'dup = 1'])

    expect(
      followIpynbEditingCell({ key: '2:code' }, aroundPivot, prefixDeleted, savedViewState)
    ).toEqual({ key: '1:code', viewState: savedViewState })
    expect(
      followIpynbEditingCell({ key: '0:code' }, aroundPivot, prefixDeleted, savedViewState)
    ).toBeNull()
    expect(
      followIpynbEditingCell({ key: '0:code' }, aroundPivot, middleReordered, savedViewState)
    ).toBeNull()
    expect(
      followIpynbEditingCell(
        { key: '1:code' },
        notebook(['a = 1', 'dup = 1', 'b = 2', 'dup = 1']),
        notebook(['z = 9', 'dup = 1', 'c = 3', 'dup = 1']),
        savedViewState
      )
    ).toBeNull()
  })

  it('closes on same-length wrong-slot rewrites while keeping pure in-place rewrites open', () => {
    const closedCases: [CellSpec[], CellSpec[], string][] = [
      [['e = 1', 'e = 1', 'p = 2'], ['z = 9', 'e = 1', 'e = 1'], '0:code'],
      [['e = 1', 'x = 2', 'y = 3'], ['z = 9', 'e = 1', 'e = 1'], '0:code'],
      [['x = 1', 'y = 2'], ['y = 2', 'z = 3'], '0:code'],
      [['c = 1', 'e = 2'], ['e = 20', 'c = 1'], '1:code'],
      [['a = 1', 'e = 2', 'x = 3', 'x = 3'], ['a = 1', 'x = 3', 'x = 3', 'z = 4'], '1:code'],
      [
        ['a = 1', 'e = 2', 'b = 3'],
        ['a = 1', { kind: 'markdown', source: 'e = 2' }, 'b = 3'],
        '1:code'
      ]
    ]
    for (const [prev, next, key] of closedCases) {
      expect(
        followIpynbEditingCell({ key }, notebook(prev), notebook(next), savedViewState)
      ).toBeNull()
    }

    const editingMiddle: IpynbEditingCell = { key: '1:code' }
    expect(
      followIpynbEditingCell(
        editingMiddle,
        notebook(['a = 1', 'e = 2', 'b = 3']),
        notebook(['a = 1', 'e = 20', 'b = 3']),
        savedViewState
      )
    ).toBe(editingMiddle)
    expect(
      followIpynbEditingCell(
        editingMiddle,
        notebook(['a = 1', 'e = 2', 'x = 3']),
        notebook(['a = 1', 'x = 3', 'x = 3']),
        savedViewState
      )
    ).toBe(editingMiddle)

    const editingFirst: IpynbEditingCell = { key: '0:code' }
    expect(
      followIpynbEditingCell(
        editingFirst,
        notebook(['e = 1', 'e = 1', 'b = 2']),
        notebook(['e = 10', 'e = 1', 'b = 2']),
        savedViewState
      )
    ).toBe(editingFirst)
  })

  it('closes when the open ID-less cell is rewritten in the same write that changes cell count', () => {
    expect(
      followIpynbEditingCell(
        { key: '1:code' },
        notebook(['a = 1', 'e = 2', 'z = 3']),
        notebook(['a = 1', 'n = 0', 'e = 20', 'z = 3']),
        savedViewState
      )
    ).toBeNull()
    expect(
      followIpynbEditingCell(
        { key: '1:code' },
        notebook(['a = 1', 'e = 2']),
        notebook(['a = 1', 'e = 20', 'extra = 3']),
        savedViewState
      )
    ).toBeNull()
  })

  it('tracks unique explicit-ID cells and closes on deletion, duplicate IDs, or newly added IDs', () => {
    const earlier = notebook([
      { id: 'cell-a', source: 'a = 1' },
      { id: 'cell-b', source: 'b = 2' }
    ])
    const reorderedRewritten = notebook([
      { id: 'cell-b', source: 'b = 2' },
      { id: 'cell-a', source: 'a = 10' }
    ])
    const deleted = notebook([{ id: 'cell-b', source: 'b = 2' }])
    const singleId = notebook([{ id: 'cell-a', source: 'a = 1' }])
    const duplicated = notebook([
      { id: 'cell-a', source: 'a = 1' },
      { id: 'cell-a', source: 'b = 2' }
    ])
    const editing: IpynbEditingCell = { key: 'cell-a' }

    expect(followIpynbEditingCell(editing, earlier, reorderedRewritten, savedViewState)).toBe(
      editing
    )
    expect(followIpynbEditingCell(editing, earlier, deleted, savedViewState)).toBeNull()
    expect(followIpynbEditingCell(editing, singleId, duplicated, savedViewState)).toBeNull()
    expect(
      followIpynbEditingCell(
        { key: '0:code' },
        notebook(['a = 1', 'b = 2']),
        notebook([
          { id: 'id-1', source: 'b = 2' },
          { id: 'id-2', source: 'a = 1' }
        ]),
        savedViewState
      )
    ).toBeNull()
  })
})
