import { describe, expect, it } from 'vitest'
import {
  deleteIpynbCell,
  insertIpynbCell,
  moveIpynbCell,
  updateIpynbCellKind,
  updateIpynbCellRun,
  updateIpynbCellSource,
  withIpynbCellIds
} from './ipynb-cell-mutations'
import { parseIpynb } from './ipynb-parse'
import { BYTE_ORDER_MARK } from '../../../../../../shared/text/byte-order-mark'

function notebook(minor: number): string {
  return JSON.stringify({
    cells: [{ cell_type: 'markdown', metadata: {}, source: ['# Title'] }],
    metadata: {},
    nbformat: 4,
    nbformat_minor: minor
  })
}

function bashNotebook(cells: Record<string, unknown>[]): string {
  return JSON.stringify({
    metadata: { kernelspec: { language: 'bash' }, language_info: { name: 'bash' } },
    nbformat: 4,
    nbformat_minor: 5,
    cells
  })
}

function cellAt(content: string, index: number): Record<string, unknown> {
  const parsed: { cells: Record<string, unknown>[] } = JSON.parse(content)
  return parsed.cells[index]
}

describe('new notebook cells', () => {
  it('carry an id only when the notebook format has one', () => {
    expect(cellAt(insertIpynbCell(notebook(4), 1, 'code'), 1)).not.toHaveProperty('id')
    expect(cellAt(deleteIpynbCell(notebook(4), 0), 0)).not.toHaveProperty('id')
    expect(cellAt(insertIpynbCell(notebook(5), 1, 'code'), 1)).toHaveProperty('id')
  })
})

describe('a notebook saved with a UTF-8 byte order mark', () => {
  it('reads like the same notebook without it and keeps it when a cell is edited', () => {
    const content = BYTE_ORDER_MARK + notebook(4)
    expect(parseIpynb(content).cells.map((cell) => cell.source)).toEqual(['# Title'])
    const next = updateIpynbCellSource(content, 0, '# Edited\nText')
    expect(next.startsWith(BYTE_ORDER_MARK)).toBe(true)
    expect(cellAt(next.slice(1), 0).source).toEqual(['# Edited\n', 'Text'])
  })
})

describe('ipynb cell mutations language metadata', () => {
  it('inserts a code cell into a bash notebook without persisting a Monaco language id', () => {
    const next = insertIpynbCell(bashNotebook([]), 0, 'code')
    expect(cellAt(next, 0).metadata).toEqual({})
    expect(parseIpynb(next).cells[0].language).toBe('shell')
  })

  it('drops the cell language id when markdown becomes code and keeps other vscode metadata', () => {
    const content = bashNotebook([
      {
        cell_type: 'markdown',
        metadata: { tags: ['setup'], vscode: { languageId: 'markdown', other: true } },
        source: ['ls']
      }
    ])
    const next = updateIpynbCellKind(content, 0, 'code')
    expect(cellAt(next, 0).metadata).toEqual({ tags: ['setup'], vscode: { other: true } })
    expect(parseIpynb(next).cells[0].language).toBe('shell')
  })

  it('removes an emptied vscode record when markdown becomes code', () => {
    const content = bashNotebook([
      { cell_type: 'markdown', metadata: { vscode: { languageId: 'markdown' } }, source: [] }
    ])
    expect(cellAt(updateIpynbCellKind(content, 0, 'code'), 0).metadata).toEqual({})
  })
})

it('edits and runs the visible cell without changing skipped notebook records', () => {
  const extension = { cell_type: 'extension', source: ['leave me alone'] }
  const code = { cell_type: 'code', source: ['a'], id: 'code' }
  const text = { cell_type: 'raw', source: ['b'], id: 'raw' }
  const original = bashNotebook([extension, code, extension, text])
  const edited = updateIpynbCellSource(original, 0, 'ls')
  const executed = updateIpynbCellRun(withIpynbCellIds(edited), 0, [], 2)
  const moved = moveIpynbCell(executed, 0, 1)
  expect(JSON.parse(moved).cells).toEqual([
    extension,
    text,
    extension,
    { ...code, source: ['ls'], outputs: [], execution_count: 2 }
  ])
})

it('preserves every byte outside the edited cell source, including exact numbers', () => {
  const content = String.raw`{"cells": [
      {"cell_type":"code","source":["old"],"metadata":{"scale":2.0},
        "outputs":[{"text":["]}","{\"","\\\\"]}]},
      {"cell_type":"raw","source":[],"metadata":{"id":12345678901234567890}}
    ],
    "metadata":{"tolerance":1e-05}
  }`
  const edited = updateIpynbCellSource(content, 0, 'changed')
  expect(edited).toBe(content.replace('["old"]', '["changed"]'))
})

describe('protected cells (editable/deletable metadata)', () => {
  const protectedNotebook = JSON.stringify({
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {},
    cells: [
      {
        id: 'instructions',
        cell_type: 'markdown',
        metadata: { editable: false, deletable: false },
        source: ['Write your answer in the next cell.']
      },
      {
        id: 'answer',
        cell_type: 'markdown',
        metadata: {},
        source: ['My answer']
      }
    ]
  })

  it('parses the editable and deletable flags onto cells', () => {
    const cells = parseIpynb(protectedNotebook).cells
    expect(cells[0].editable).toBe(false)
    expect(cells[0].deletable).toBe(false)
    expect(cells[1].editable).toBe(true)
    expect(cells[1].deletable).toBe(true)
  })

  it('keeps a protected cell source and type through an edit', () => {
    const next = updateIpynbCellSource(protectedNotebook, 0, 'Overwritten')
    expect(parseIpynb(next).cells[0].source).toBe('Write your answer in the next cell.')
    expect(parseIpynb(next).cells[0].kind).toBe('markdown')
  })

  it('still edits an unprotected cell in the same notebook', () => {
    const next = updateIpynbCellSource(protectedNotebook, 1, 'Updated answer')
    expect(parseIpynb(next).cells[1].source).toBe('Updated answer')
    expect(parseIpynb(next).cells[0].source).toBe('Write your answer in the next cell.')
  })

  it('keeps a protected cell through a delete', () => {
    const next = deleteIpynbCell(protectedNotebook, 0)
    const cells = parseIpynb(next).cells
    expect(cells.some((cell) => cell.id === 'instructions')).toBe(true)
    expect(cells.map((cell) => cell.id)).toEqual(['instructions', 'answer'])
  })

  it('still deletes an unprotected cell in the same notebook', () => {
    const next = deleteIpynbCell(protectedNotebook, 1)
    expect(parseIpynb(next).cells.map((cell) => cell.id)).toEqual(['instructions'])
  })

  it('deletes a non-editable cell whose deletable flag is unset', () => {
    const content = JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {},
      cells: [
        {
          id: 'locked-text',
          cell_type: 'markdown',
          metadata: { editable: false },
          source: ['Read me']
        },
        { id: 'free', cell_type: 'markdown', metadata: {}, source: ['Type here'] }
      ]
    })
    expect(parseIpynb(deleteIpynbCell(content, 0)).cells.map((cell) => cell.id)).toEqual(['free'])
  })

  it('keeps a single remaining protected notebook cell from being replaced', () => {
    const content = JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {},
      cells: [
        {
          id: 'only',
          cell_type: 'code',
          metadata: { deletable: false },
          source: ['keep = True']
        }
      ]
    })
    const next = deleteIpynbCell(content, 0)
    const cells = parseIpynb(next).cells
    expect(cells).toHaveLength(1)
    expect(cells[0].id).toBe('only')
    expect(cells[0].source).toBe('keep = True')
    expect(cells[0].kind).toBe('code')
  })

  it('keeps a protected cell type through a kind change but allows an editable one', () => {
    expect(parseIpynb(updateIpynbCellKind(protectedNotebook, 0, 'code')).cells[0].kind).toBe(
      'markdown'
    )
    expect(parseIpynb(updateIpynbCellKind(protectedNotebook, 1, 'code')).cells[1].kind).toBe('code')
  })
})
