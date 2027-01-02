import { describe, expect, it } from 'vitest'
import {
  deleteIpynbCell,
  insertIpynbCell,
  moveIpynbCell,
  restoreIpynbCell,
  updateIpynbCellKind,
  updateIpynbCellRuns,
  updateIpynbCellSources,
  withIpynbCellIds,
  type DeletedIpynbCell
} from './ipynb-cell-mutations'
import { parseIpynb } from '@/lib/editor/notebook/ipynb-parse'
import { BYTE_ORDER_MARK } from '#shared/text/byte-order-mark'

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

describe('a notebook saved with a UTF-8 byte order mark', () => {
  it('reads like the same notebook without it and keeps it when a cell is edited', () => {
    const content = BYTE_ORDER_MARK + notebook(4)
    expect(parseIpynb(content).cells.map((cell) => cell.source)).toEqual(['# Title'])
    const next = updateIpynbCellSources(content, [{ index: 0, source: '# Edited\nText' }])
    expect(next.startsWith(BYTE_ORDER_MARK)).toBe(true)
    expect(cellAt(next.slice(1), 0).source).toEqual(['# Edited\n', 'Text'])
  })
})

it('edits and runs the visible cell without changing skipped notebook records', () => {
  const extension = { cell_type: 'extension', source: ['leave me alone'] }
  const code = { cell_type: 'code', source: ['a'], id: 'code' }
  const text = { cell_type: 'raw', source: ['b'], id: 'raw' }
  const original = bashNotebook([extension, code, extension, text])
  const edited = updateIpynbCellSources(original, [{ index: 0, source: 'ls' }])
  const executed = updateIpynbCellRuns(withIpynbCellIds(edited), [
    { index: 0, outputs: [], executionCount: 2 }
  ])
  const moved = moveIpynbCell(executed, 0, 1)
  expect(JSON.parse(moved).cells).toEqual([
    extension,
    text,
    extension,
    { ...code, source: ['ls'], outputs: [], execution_count: 2 }
  ])
})

it('preserves the cell language override when Code is selected again', () => {
  const content = bashNotebook([
    {
      id: 'query',
      cell_type: 'code',
      metadata: { vscode: { languageId: 'sql' } },
      source: ['SELECT 1'],
      outputs: [],
      execution_count: null
    }
  ])

  expect(updateIpynbCellKind(content, 0, 'code')).toBe(content)
})

it('gives a cell that repeats an earlier id one of its own', () => {
  const copies = ['a()', 'b()'].map((code) => ({ cell_type: 'code', source: [code], id: 'copy' }))
  const [first, second] = parseIpynb(withIpynbCellIds(bashNotebook(copies))).cells
  expect([first.id, first.source, second.source]).toEqual(['copy', 'a()', 'b()'])
  expect(second.id).not.toBe('copy')
  expect(second.id).not.toBeNull()
})

it('preserves every byte outside the edited cell source, including exact numbers', () => {
  const content = String.raw`{"cells": [
      {"cell_type":"code","source":["old"],"metadata":{"scale":2.0},
        "outputs":[{"text":["]}","{\"","\\\\"]}]},
      {"cell_type":"raw","source":[],"metadata":{"id":12345678901234567890}}
    ],
    "metadata":{"tolerance":1e-05}
  }`
  const edited = updateIpynbCellSources(content, [{ index: 0, source: 'changed' }])
  expect(edited).toBe(content.replace('["old"]', '["changed"]'))
})

it('puts a deleted cell back byte for byte, beside its neighbor and among later edits', () => {
  const trained = String.raw`{"cell_type":"code","id":"train","metadata":{"scale":2.0,"id":12345678901234567890},
    "execution_count":7,"source":["fit()"],"outputs":[{"output_type":"stream","text":["]}\\"]}]}`
  const before = `{"nbformat":4,"nbformat_minor":5,"metadata":{},"cells":[
    {"cell_type":"markdown","id":"title","metadata":{},"source":["# Title"]},
    {"cell_type":"code","id":"load","metadata":{},"source":["load()"],"outputs":[],"execution_count":1},
    ${trained},
    {"cell_type":"raw","id":"end","metadata":{},"source":["end"]}
  ]}`
  const deleted: DeletedIpynbCell[] = []
  let content = deleteIpynbCell(before, 2, (cell) => deleted.push(cell))
  content = moveIpynbCell(insertIpynbCell(content, 0, 'markdown'), 2, 1)
  content = updateIpynbCellSources(content, [{ index: 3, source: 'load(all)' }])
  content = updateIpynbCellRuns(content, [
    { index: 3, outputs: [{ output_type: 'stream', text: 'loaded' }], executionCount: 8 }
  ])
  const restored = restoreIpynbCell(content, deleted[0])

  expect(restored).toContain(trained)
  const { cells } = parseIpynb(restored)
  expect(cells.map((cell) => cell.source)).toEqual(['', '# Title', 'end', 'load(all)', 'fit()'])
  expect(cells[3].outputs).toEqual([{ kind: 'stream', name: 'stdout', text: 'loaded' }])
})

describe('cells protected by editable/deletable metadata', () => {
  const notebookWith = (...metadata: Record<string, boolean>[]): string =>
    JSON.stringify({
      nbformat: 4,
      nbformat_minor: 5,
      metadata: {},
      cells: metadata.map((entry, index) => ({
        id: `cell-${index}`,
        cell_type: 'markdown',
        metadata: entry,
        source: ['Read me']
      }))
    })

  it('leaves the file untouched by an edit, a type change or a delete', () => {
    const content = notebookWith({ editable: false, deletable: false }, {})
    expect(updateIpynbCellSources(content, [{ index: 0, source: 'Overwritten' }])).toBe(content)
    expect(updateIpynbCellKind(content, 0, 'code')).toBe(content)
    expect(deleteIpynbCell(content, 0)).toBe(content)
  })

  it('does not replace a sole protected cell with an empty one', () => {
    const content = notebookWith({ deletable: false })
    expect(deleteIpynbCell(content, 0)).toBe(content)
  })
})
