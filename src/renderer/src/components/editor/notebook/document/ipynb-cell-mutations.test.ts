import { describe, expect, it } from 'vitest'
import { selectHiddenNotebookOutputs } from '../outputs/ipynb-output-draw-budget'
import {
  deleteIpynbCell,
  insertIpynbCell,
  updateIpynbCellKind,
  updateIpynbCellSource
} from './ipynb-cell-mutations'
import { parseIpynb } from './ipynb-parse'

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

const root = {
  cells: [{ cell_type: 'code', metadata: { tags: ['a'] }, source: ['x'], outputs: [] }],
  metadata: { kernelspec: { name: 'python3' } },
  nbformat: 4,
  nbformat_minor: 5
}

it('writes an edited notebook in the formatting it was read in', () => {
  for (const original of [
    `${JSON.stringify(root, null, 1)}\n`, // Jupyter
    `${JSON.stringify(root, null, 2)}\n`,
    `${JSON.stringify(root, null, '\t')}\n`,
    JSON.stringify(root),
    // Windows line endings: the indent is still kept; lines are written with \n.
    `${JSON.stringify(root, null, 1).replaceAll('\n', '\r\n')}\n`
  ]) {
    const edited = updateIpynbCellSource(original, 0, 'y')
    // Only the edited source changes: same indent, same trailing newline, same length.
    expect(edited.length).toBe(original.replaceAll('\r\n', '\n').length)
    expect(JSON.parse(edited)).toEqual({ ...root, cells: [{ ...root.cells[0], source: ['y'] }] })
  }
})

it('keeps an output the view hides, and all metadata, through a cell edit', () => {
  const rows = Array.from({ length: 2000 }, (_, row) => ({ row, ok: row % 2 === 0 }))
  const notebook = {
    ...root,
    cells: [
      {
        ...root.cells[0],
        metadata: { profile: rows },
        outputs: [
          { output_type: 'display_data', metadata: {}, data: { 'application/json': { rows } } }
        ]
      }
    ],
    metadata: { widgets: { state: rows } }
  }
  const original = JSON.stringify(notebook)
  const { cells } = parseIpynb(original)
  expect(selectHiddenNotebookOutputs(cells, 1000)?.has(cells[0].outputs[0])).toBe(true)

  const edited = updateIpynbCellSource(original, 0, 'y')
  expect(edited.length).toBe(original.length)
  expect(JSON.parse(edited)).toEqual({
    ...notebook,
    cells: [{ ...notebook.cells[0], source: ['y'] }]
  })
})
