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

it('keeps attachments through a code edit without leaving them on an ID-less code cell', () => {
  const metadata = { 'orca.textCellAttachments': { version: 1, json: '{}' } }
  const attachments = { 'map.png': { 'image/png': ['YWJj', 'ZA=='] } }
  const cell = {
    cell_type: 'markdown',
    source: ['![map](attachment:map.png)'],
    metadata,
    attachments
  }
  const input = JSON.stringify({ nbformat: 4, nbformat_minor: 4, metadata: {}, cells: [cell] })
  const code = updateIpynbCellKind(input, 0, 'code')
  expect(cellAt(code, 0)).not.toHaveProperty('attachments')
  const edited = updateIpynbCellSource(code, 0, 'Revised')
  const reopened: { cells: { metadata: Record<string, unknown> }[] } = JSON.parse(edited)
  reopened.cells[0].metadata['orca.textCellAttachments__'] = 'leave alone'
  const restored = updateIpynbCellKind(JSON.stringify(reopened), 0, 'markdown')
  expect(cellAt(restored, 0)).toEqual({
    ...cell,
    metadata: { ...metadata, 'orca.textCellAttachments__': 'leave alone' },
    source: ['Revised']
  })
})

it('round-trips a readable image next to a malformed attachment', () => {
  const attachments = { 'chart.png': { 'image/png': 'YWJj' }, other: null }
  const cell = {
    cell_type: 'markdown',
    source: ['![chart](attachment:chart.png)'],
    metadata: {},
    attachments
  }
  const code = updateIpynbCellKind(bashNotebook([cell]), 0, 'code')
  expect(cellAt(code, 0)).not.toHaveProperty('attachments')
  expect(cellAt(updateIpynbCellKind(code, 0, 'markdown'), 0)).toEqual(cell)
})

it('leaves attachment-like metadata on a text cell that never had attachments', () => {
  const metadata = {
    'orca.textCellAttachments': { version: 1, json: '{}' },
    'orca.textCellAttachments_': { version: 1, preserve: 'orca.textCellAttachments' }
  }
  const cell = { cell_type: 'markdown', source: ['text'], metadata }
  const input = JSON.stringify({ nbformat: 4, nbformat_minor: 4, metadata: {}, cells: [cell] })
  const code = updateIpynbCellKind(input, 0, 'code')
  expect(cellAt(updateIpynbCellKind(code, 0, 'markdown'), 0)).toEqual(cell)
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
