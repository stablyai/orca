import { describe, expect, it } from 'vitest'
import type { editor } from 'monaco-editor'
import { parseIpynb, type IpynbCellKind, type ParsedIpynb } from '@/lib/editor/notebook/ipynb-parse'
import { followIpynbEditingCell, type IpynbEditingCell } from './useIpynbEditingCell'

type CellSpec = {
  source: string
  kind?: IpynbCellKind
  id?: string
}

function notebook(cells: CellSpec[]): ParsedIpynb {
  return parseIpynb(
    JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {},
      cells: cells.map(({ source, kind = 'code', id }) => ({
        ...(id === undefined ? {} : { id }),
        cell_type: kind,
        metadata: {},
        source: [source],
        ...(kind === 'code' ? { outputs: [], execution_count: null } : {})
      }))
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
  it('keeps an ID-less open cell when an explicit-ID lookalike moves across it', () => {
    const earlier = notebook([
      { source: 'c = 1' },
      { source: 'x = 1' },
      { id: 'cell-b', source: 'x = 1' }
    ])
    const sameSlot = notebook([
      { id: 'cell-b', source: 'x = 1' },
      { source: 'x = 1' },
      { source: 'c = 1' }
    ])
    const shifted = notebook([
      { id: 'cell-b', source: 'x = 1' },
      { source: 'c = 1' },
      { source: 'x = 1' }
    ])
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
  })

  it('keeps the first duplicate open and closes the second when one adjacent duplicate is deleted', () => {
    const earlier = notebook([{ source: 'dup = 1' }, { source: 'dup = 1' }, { source: 'end = 2' }])
    const latest = notebook([{ source: 'dup = 1' }, { source: 'end = 2' }])
    const first: IpynbEditingCell = { key: '0:code' }
    const second: IpynbEditingCell = { key: '1:code' }

    expect(followIpynbEditingCell(first, earlier, latest, savedViewState)).toBe(first)
    expect(followIpynbEditingCell(second, earlier, latest, savedViewState)).toBeNull()
  })

  it('follows the surviving suffix twin around a pivot and closes the deleted prefix twin', () => {
    const earlier = notebook([
      { source: 'dup = 1' },
      { source: 'pivot = 0' },
      { source: 'dup = 1' }
    ])
    const latest = notebook([{ source: 'pivot = 0' }, { source: 'dup = 1' }])

    expect(followIpynbEditingCell({ key: '2:code' }, earlier, latest, savedViewState)).toEqual({
      key: '1:code',
      viewState: savedViewState
    })
    expect(followIpynbEditingCell({ key: '0:code' }, earlier, latest, savedViewState)).toBeNull()
  })

  it('closes instead of guessing by rank when identical ID-less cells reorder in the middle', () => {
    const earlier = notebook([
      { source: 'dup = 1' },
      { source: 'pivot = 0' },
      { source: 'dup = 1' }
    ])
    const latest = notebook([{ source: 'pivot = 0' }, { source: 'dup = 1' }, { source: 'dup = 1' }])

    expect(followIpynbEditingCell({ key: '0:code' }, earlier, latest, savedViewState)).toBeNull()
  })

  it('follows a unique ID-less cell across insertions and deletions above while preserving viewState', () => {
    const base = notebook([{ source: 'a = 1' }, { source: 'b = 2' }])
    const addedAbove = notebook([{ source: 'new = 0' }, { source: 'a = 1' }, { source: 'b = 2' }])

    expect(followIpynbEditingCell({ key: '1:code' }, base, addedAbove, savedViewState)).toEqual({
      key: '2:code',
      viewState: savedViewState
    })
    expect(followIpynbEditingCell({ key: '2:code' }, addedAbove, base, savedViewState)).toEqual({
      key: '1:code',
      viewState: savedViewState
    })

    const withTail = notebook([{ source: 'a = 1' }, { source: 'b = 2' }, { source: 'c = 3' }])
    const addedAboveAndTailChanged = notebook([
      { source: 'new = 0' },
      { source: 'a = 1' },
      { source: 'b = 2' },
      { source: 'c = 30' }
    ])
    expect(
      followIpynbEditingCell({ key: '1:code' }, withTail, addedAboveAndTailChanged, savedViewState)
    ).toEqual({
      key: '2:code',
      viewState: savedViewState
    })
  })

  it('closes on same-length wrong-slot rewrites and kind changes instead of targeting another cell', () => {
    const shiftReplace = notebook([{ source: 'x = 1' }, { source: 'y = 2' }])
    const shiftReplaceAfter = notebook([{ source: 'y = 2' }, { source: 'z = 3' }])
    expect(
      followIpynbEditingCell({ key: '0:code' }, shiftReplace, shiftReplaceAfter, savedViewState)
    ).toBeNull()

    const swapRewrite = notebook([{ source: 'c = 1' }, { source: 'e = 2' }])
    const swapRewriteAfter = notebook([{ source: 'e = 20' }, { source: 'c = 1' }])
    expect(
      followIpynbEditingCell({ key: '1:code' }, swapRewrite, swapRewriteAfter, savedViewState)
    ).toBeNull()

    const kindBefore = notebook([{ source: 'a = 1' }, { source: 'e = 2' }, { source: 'b = 3' }])
    const kindAfter = notebook([
      { source: 'a = 1' },
      { kind: 'markdown', source: 'e = 2' },
      { source: 'b = 3' }
    ])
    expect(
      followIpynbEditingCell({ key: '1:code' }, kindBefore, kindAfter, savedViewState)
    ).toBeNull()
  })

  it('keeps the open editor on a pure in-place rewrite when total cell count is unchanged', () => {
    const earlier = notebook([{ source: 'a = 1' }, { source: 'e = 2' }, { source: 'b = 3' }])
    const latest = notebook([
      { source: 'a = 1' },
      { source: 'e = 2  # formatted' },
      { source: 'b = 3' }
    ])
    const editing: IpynbEditingCell = { key: '1:code' }

    expect(followIpynbEditingCell(editing, earlier, latest, savedViewState)).toBe(editing)
  })

  it('closes when the open ID-less cell is rewritten in the same write that changes cell count', () => {
    const insertedEarlier = notebook([
      { source: 'a = 1' },
      { source: 'e = 2' },
      { source: 'z = 3' }
    ])
    const insertedLatest = notebook([
      { source: 'a = 1' },
      { source: 'n = 0' },
      { source: 'e = 20' },
      { source: 'z = 3' }
    ])
    expect(
      followIpynbEditingCell({ key: '1:code' }, insertedEarlier, insertedLatest, savedViewState)
    ).toBeNull()

    const appendedEarlier = notebook([{ source: 'a = 1' }, { source: 'e = 2' }])
    const appendedLatest = notebook([
      { source: 'a = 1' },
      { source: 'e = 20' },
      { source: 'extra = 3' }
    ])
    expect(
      followIpynbEditingCell({ key: '1:code' }, appendedEarlier, appendedLatest, savedViewState)
    ).toBeNull()
  })

  it('tracks explicit-ID cells across reorders and rewrites and closes when deleted or when IDs are added', () => {
    const earlier = notebook([
      { id: 'cell-a', source: 'a = 1' },
      { id: 'cell-b', source: 'b = 2' }
    ])
    const reorderedRewritten = notebook([
      { id: 'cell-b', source: 'b = 2' },
      { id: 'cell-a', source: 'a = 10' }
    ])
    const deleted = notebook([{ id: 'cell-b', source: 'b = 2' }])
    const editing: IpynbEditingCell = { key: 'cell-a' }

    expect(followIpynbEditingCell(editing, earlier, reorderedRewritten, savedViewState)).toBe(
      editing
    )
    expect(followIpynbEditingCell(editing, earlier, deleted, savedViewState)).toBeNull()

    const idless = notebook([{ source: 'a = 1' }, { source: 'b = 2' }])
    const idsAddedAndMoved = notebook([
      { id: 'id-1', source: 'b = 2' },
      { id: 'id-2', source: 'a = 1' }
    ])
    expect(
      followIpynbEditingCell({ key: '0:code' }, idless, idsAddedAndMoved, savedViewState)
    ).toBeNull()
  })

  it('handles null editing and empty notebooks without throwing', () => {
    const empty = notebook([])
    const single = notebook([{ source: 'only = 1' }])

    expect(followIpynbEditingCell(null, single, empty, savedViewState)).toBeNull()
    expect(followIpynbEditingCell({ key: '0:code' }, single, empty, savedViewState)).toBeNull()
    expect(followIpynbEditingCell({ key: '0:code' }, empty, single, savedViewState)).toBeNull()
  })
})
