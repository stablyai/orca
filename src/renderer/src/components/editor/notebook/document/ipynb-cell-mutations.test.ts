import { describe, expect, it } from 'vitest'
import {
  deleteIpynbCell,
  insertIpynbCell,
  updateIpynbCellKind,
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

describe('numbers a JS number cannot reproduce', () => {
  it('keep their text in untouched cells when another cell is edited', () => {
    const content = `{
 "cells": [
  {
   "cell_type": "code",
   "execution_count": 3,
   "metadata": {
    "lr": 1e-05,
    "scale": 2.0,
    "execution_count": 12345678901234567890
   },
   "outputs": [
    12345678901234567890
   ],
   "source": []
  },
  {
   "cell_type": "markdown",
   "metadata": {},
   "source": [
    "old"
   ]
  }
 ],
 "metadata": {},
 "nbformat": 4,
 "nbformat_minor": 5
}
`
    expect(updateIpynbCellSource(content, 1, 'new')).toBe(content.replace('old', 'new'))
  })

  it('still counts a newer minor version written as 6.0 when cells get ids', () => {
    const next = withIpynbCellIds(
      '{"cells":[{"cell_type":"raw"}],"metadata":{},"nbformat":4,"nbformat_minor":6.0}'
    )
    expect(next).toContain('"nbformat_minor": 6.0\n')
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
