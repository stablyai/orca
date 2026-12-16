import { describe, expect, it } from 'vitest'
import {
  deleteIpynbCell,
  insertIpynbCell,
  moveIpynbCell,
  updateIpynbCellKind,
  updateIpynbCellSource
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

describe('a notebook that is not formatted the way Jupyter writes it', () => {
  const root = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {},
    cells: [
      { cell_type: 'markdown', id: 'a', metadata: {}, source: ['old'] },
      { cell_type: 'markdown', id: 'b', metadata: { title: '<é & 😀>' }, source: ['a\n', 'b'] }
    ]
  }
  const jupyter = `${JSON.stringify(root, null, 1)}\n`
  const rawAndEscaped = {
    ...root,
    cells: [root.cells[0], { ...root.cells[1], source: ['<b>'] }]
  }
  it.each([
    ['Jupyter, the control', jupyter],
    ['Colab', JSON.stringify(root, null, 2)],
    ['four spaces', `${JSON.stringify(root, null, 4)}\n`],
    ['tabs', `${JSON.stringify(root, null, '\t')}\n`],
    // Wider than the ten characters JSON.stringify keeps.
    ['twelve spaces', `${JSON.stringify(root, null, '\t').replace(/\t/g, ' '.repeat(12))}\n`],
    ['line breaks without an indent', jupyter.replace(/\n +/g, '\n')],
    ['one line', JSON.stringify(root)],
    ['CRLF', jupyter.replace(/\n/g, '\r\n')],
    [
      'escaped markup',
      jupyter.replace('<', '\\u003c').replace('>', '\\u003e').replace('&', '\\u0026')
    ],
    ['escaped angle brackets only', jupyter.replace('<', '\\u003c').replace('>', '\\u003e')],
    ['escaped non-ASCII', jupyter.replace('é', '\\u00e9').replace('😀', '\\ud83d\\ude00')],
    ['a literal \\u003c in text', jupyter.replace('<é & 😀>', '\\\\u003c')],
    [
      'an escaped < in one string and a raw < in another',
      `${JSON.stringify(rawAndEscaped, null, 1)}\n`.replace('<', '\\u003c')
    ]
  ])('keeps its format when cells change: %s', (_, content) => {
    expect(updateIpynbCellSource(content, 0, 'new')).toBe(content.replace('old', 'new'))
    expect(moveIpynbCell(moveIpynbCell(content, 0, 1), 1, -1)).toBe(content)
    expect(deleteIpynbCell(insertIpynbCell(content, 1, 'code'), 1)).toBe(content)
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
