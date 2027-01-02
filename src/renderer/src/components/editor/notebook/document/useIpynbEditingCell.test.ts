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

const follow = (editing: string | IpynbEditingCell, prev: CellSpec[], next: CellSpec[]) =>
  followIpynbEditingCell(
    typeof editing === 'string' ? { key: editing } : editing,
    notebook(prev),
    notebook(next),
    savedViewState
  )

const moved = (key: string): IpynbEditingCell => ({ key, viewState: savedViewState })

describe('followIpynbEditingCell', () => {
  it('keeps an ID-less cell separate from explicit-ID lookalikes while following shifts above', () => {
    const earlier: CellSpec[] = ['c = 1', 'x = 1', { id: 'cell-b', source: 'x = 1' }]
    const editing: IpynbEditingCell = { key: '1:code' }
    expect(follow(editing, earlier, [{ id: 'cell-b', source: 'x = 1' }, 'x = 1', 'c = 1'])).toBe(
      editing
    )
    expect(follow(editing, earlier, [{ id: 'cell-b', source: 'x = 1' }, 'c = 1', 'x = 1'])).toEqual(
      moved('2:code')
    )

    const md = (source: string, id?: string): CellSpec => ({ kind: 'markdown', source, id })
    const editingMd: IpynbEditingCell = { key: '1:markdown' }
    expect(
      follow(
        editingMd,
        [md('# C'), md('# X'), md('# X', 'md-b')],
        [md('# X', 'md-b'), md('# X'), md('# C')]
      )
    ).toBe(editingMd)

    // Guard #103410 add/remove-above continuity and viewState preservation.
    const base = ['a = 1', 'b = 2']
    const addedAbove = ['new = 0', 'a = 1', 'b = 2']
    expect(follow('1:code', base, addedAbove)).toEqual(moved('2:code'))
    expect(follow('2:code', addedAbove, base)).toEqual(moved('1:code'))
    expect(
      follow('1:code', ['a = 1', 'b = 2', 'c = 3'], ['new = 0', 'a = 1', 'b = 2', 'c = 30'])
    ).toEqual(moved('2:code'))
  })

  it('keeps the first duplicate open and closes the second when one adjacent duplicate is deleted', () => {
    const earlier = ['dup = 1', 'dup = 1', 'end = 2']
    const latest = ['dup = 1', 'end = 2']
    const first: IpynbEditingCell = { key: '0:code' }
    expect(follow(first, earlier, latest)).toBe(first)
    expect(follow('1:code', earlier, latest)).toBeNull()
  })

  it('follows a surviving suffix twin around a pivot and closes ambiguous middle twins', () => {
    const aroundPivot = ['dup = 1', 'pivot = 0', 'dup = 1']
    const prefixDeleted = ['pivot = 0', 'dup = 1']
    expect(follow('2:code', aroundPivot, prefixDeleted)).toEqual(moved('1:code'))
    expect(follow('0:code', aroundPivot, prefixDeleted)).toBeNull()
    expect(follow('0:code', aroundPivot, ['pivot = 0', 'dup = 1', 'dup = 1'])).toBeNull()
    expect(
      follow(
        '1:code',
        ['a = 1', 'dup = 1', 'b = 2', 'dup = 1'],
        ['z = 9', 'dup = 1', 'c = 3', 'dup = 1']
      )
    ).toBeNull()
  })

  it('closes on same-length wrong-slot rewrites while keeping pure in-place rewrites open', () => {
    const closedCases: [CellSpec[], CellSpec[], string][] = [
      [['e = 1', 'a = 2', 'b = 3'], ['z = 9', { id: '1', source: 'e = 1' }, 'a = 2'], '0:code'],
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
      expect(follow(key, prev, next)).toBeNull()
    }

    const openCases: [CellSpec[], CellSpec[], string][] = [
      [['a = 1', 'e = 2', 'b = 3'], ['a = 1', 'e = 20', 'b = 3'], '1:code'],
      [['a = 1', 'e = 2', 'x = 3'], ['a = 1', 'x = 3', 'x = 3'], '1:code'],
      [['e = 1', 'e = 1', 'b = 2'], ['e = 10', 'e = 1', 'b = 2'], '0:code']
    ]
    for (const [prev, next, key] of openCases) {
      const editing: IpynbEditingCell = { key }
      expect(follow(editing, prev, next)).toBe(editing)
    }
  })

  it('closes when the open ID-less cell is rewritten in the same write that changes cell count', () => {
    expect(
      follow('1:code', ['a = 1', 'e = 2', 'z = 3'], ['a = 1', 'n = 0', 'e = 20', 'z = 3'])
    ).toBeNull()
    expect(follow('1:code', ['a = 1', 'e = 2'], ['a = 1', 'e = 20', 'extra = 3'])).toBeNull()
  })

  it('tracks unique explicit-ID cells and closes on deletion, duplicate IDs, or newly added IDs', () => {
    const a: CellSpec = { id: 'cell-a', source: 'a = 1' }
    const b: CellSpec = { id: 'cell-b', source: 'b = 2' }
    const editing: IpynbEditingCell = { key: 'cell-a' }
    expect(follow(editing, [a, b], [b, { id: 'cell-a', source: 'a = 10' }])).toBe(editing)
    expect(follow(editing, [a, b], [b])).toBeNull()
    expect(follow(editing, [a], [a, { id: 'cell-a', source: 'b = 2' }])).toBeNull()
    expect(
      follow(
        '0:code',
        ['a = 1', 'b = 2'],
        [
          { id: 'id-1', source: 'b = 2' },
          { id: 'id-2', source: 'a = 1' }
        ]
      )
    ).toBeNull()
  })
})
