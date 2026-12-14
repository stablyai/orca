import { describe, expect, it } from 'vitest'
import {
  applyIpynbStructuralChange,
  deleteIpynbCell,
  insertIpynbCell,
  updateIpynbCellKind,
  updateIpynbCellRuns,
  updateIpynbCellSource,
  updateIpynbCellSources
} from './ipynb-cell-mutations'
import { parseIpynb } from './ipynb-parse'
import { rebaseIpynbSourceDrafts } from './ipynb-source-drafts'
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

it('applies a queued deletion after an output commit but leaves a changed target alone', () => {
  const notes = { id: 'notes', cell_type: 'markdown', metadata: {}, source: ['Notes'] }
  const code = {
    id: 'code',
    cell_type: 'code',
    metadata: {},
    source: ['print(42)'],
    execution_count: null,
    outputs: []
  }
  const requested = bashNotebook([notes, code])
  const updated = updateIpynbCellRuns(requested, [
    {
      index: 1,
      outputs: [{ output_type: 'stream', name: 'stdout', text: '42\n' }],
      executionCount: 1
    }
  ])
  const deleteNotes = (content: string): string => deleteIpynbCell(content, 0)
  const deleted = applyIpynbStructuralChange(requested, updated, deleteNotes)
  expect(parseIpynb(deleted).cells).toMatchObject([
    { id: 'code', executionCount: 1, outputs: [{ kind: 'stream', text: '42\n' }] }
  ])

  const reloaded = bashNotebook([code, notes])
  expect(applyIpynbStructuralChange(requested, reloaded, deleteNotes)).toBe(reloaded)

  const newlyProtected = bashNotebook([{ ...notes, metadata: { editable: false } }, code])
  const convertNotes = (content: string): string => updateIpynbCellKind(content, 0, 'code')
  expect(applyIpynbStructuralChange(requested, newlyProtected, convertNotes)).toBe(newlyProtected)
})

it('keeps protected notebook cells intact when editing and deleting', () => {
  const instructions = {
    id: 'instructions',
    cell_type: 'markdown',
    metadata: { editable: false },
    source: ['Complete the exercise.']
  }
  const answer = {
    id: 'answer',
    cell_type: 'markdown',
    metadata: { deletable: false },
    source: ['Answer here.']
  }
  const notes = { id: 'notes', cell_type: 'raw', metadata: {}, source: [] }
  const content = bashNotebook([instructions, answer, notes])
  expect(updateIpynbCellSource(content, 0, 'Changed')).toBe(content)
  expect(updateIpynbCellKind(content, 0, 'code')).toBe(content)
  expect(deleteIpynbCell(content, 0)).toBe(content)
  expect(deleteIpynbCell(content, 1)).toBe(content)
  const single = bashNotebook([answer])
  expect(deleteIpynbCell(single, 0)).toBe(single)

  const changed = updateIpynbCellSources(content, [
    { index: 0, source: 'Changed' },
    { index: 1, source: 'My answer.' }
  ])
  expect(cellAt(changed, 0)).toEqual(instructions)
  expect(cellAt(changed, 1)).toEqual({ ...answer, source: ['My answer.'] })
  expect(parseIpynb(deleteIpynbCell(changed, 2)).cells.map((cell) => cell.id)).toEqual([
    'instructions',
    'answer'
  ])

  expect(
    rebaseIpynbSourceDrafts(
      parseIpynb(content).cells,
      { instructions: 'Draft written before reload' },
      {
        instructions: {
          source: 'Complete the exercise.',
          cellKinds: ['markdown', 'markdown', 'raw']
        }
      }
    )
  ).toEqual({ updates: [], dropped: ['instructions'], lostTyping: true })
})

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
