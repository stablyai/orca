import { describe, expect, it } from 'vitest'
import {
  clearIpynbOutputs,
  deleteIpynbCell,
  insertIpynbCell,
  moveIpynbCell,
  updateIpynbCellKind,
  updateIpynbCellRun,
  updateIpynbCellRuns,
  updateIpynbCellSource,
  updateIpynbCellSources,
  withIpynbCellIds
} from './ipynb-cell-mutations'

// Written the way Jupyter does: indent 1, sorted keys, floats and ints as Python prints them.
const pythonWritten = `{
 "cells": [
  {
   "cell_type": "code",
   "execution_count": 3,
   "id": "c1",
   "metadata": {},
   "outputs": [],
   "source": [
    "x = 1\\n"
   ]
  },
  {
   "cell_type": "code",
   "execution_count": 4,
   "id": "c2",
   "metadata": {
    "lr": 1e-05,
    "scale": 2.0,
    "seed": 12345678901234567890
   },
   "outputs": [
    {
     "data": {
      "application/json": {
       "loss": 1000.0,
       "step": 0.5
      }
     },
     "execution_count": 4,
     "metadata": {},
     "output_type": "execute_result"
    }
   ],
   "source": [
    "y = 2\\n"
   ]
  }
 ],
 "metadata": {
  "tolerance": 1e-10
 },
 "nbformat": 4,
 "nbformat_minor": 5
}
`

const untouchedNumberLines = [
  '"lr": 1e-05,',
  '"scale": 2.0,',
  '"seed": 12345678901234567890',
  '"loss": 1000.0,',
  '"tolerance": 1e-10'
]

function cellIds(content: string): string[] {
  const saved: { cells: { id: string }[] } = JSON.parse(content)
  return saved.cells.map((cell) => cell.id)
}

describe('ipynb cell mutations keep the number text the user did not edit', () => {
  const noIds = pythonWritten.replaceAll(/ *"id": "c\d",\n/g, '')
  const outputLines = ['"loss": 1000.0,']
  // '*' marks a cell id the operation generates.
  const operations: {
    name: string
    run: (content: string) => string
    ids: string[]
    input?: string
    dropped?: string[]
  }[] = [
    {
      name: 'a source edit',
      run: (content) => updateIpynbCellSource(content, 0, 'x = 10\n'),
      ids: ['c1', 'c2']
    },
    {
      name: 'a batch of source edits',
      run: (content) => updateIpynbCellSources(content, [{ index: 0, source: 'x = 10\n' }]),
      ids: ['c1', 'c2']
    },
    {
      name: 'a cell type change',
      run: (content) => updateIpynbCellKind(content, 0, 'markdown', 'python'),
      ids: ['c1', 'c2']
    },
    {
      name: 'a cell run',
      run: (content) => updateIpynbCellRun(content, 0, [], 5),
      ids: ['c1', 'c2']
    },
    {
      name: 'a batch of cell runs',
      run: (content) =>
        updateIpynbCellRuns(content, [{ index: 0, outputs: [], executionCount: 5 }]),
      ids: ['c1', 'c2']
    },
    {
      name: 'clearing outputs',
      run: clearIpynbOutputs,
      ids: ['c1', 'c2'],
      dropped: outputLines
    },
    {
      name: 'inserting a cell',
      run: (content) => insertIpynbCell(content, 0, 'code', 'python'),
      ids: ['*', 'c1', 'c2']
    },
    {
      name: 'deleting the first cell',
      run: (content) => deleteIpynbCell(content, 0),
      ids: ['c2']
    },
    {
      name: 'moving the first cell down',
      run: (content) => moveIpynbCell(content, 0, 1),
      ids: ['c2', 'c1']
    },
    {
      name: 'adding cell ids',
      input: noIds,
      run: withIpynbCellIds,
      ids: ['*', '*']
    }
  ]

  it.each(operations)('after $name', ({ run, input = pythonWritten, ids, dropped = [] }) => {
    const saved = run(input)
    expect(saved).not.toBe(input)
    for (const line of untouchedNumberLines.filter((line) => !dropped.includes(line))) {
      expect(saved).toContain(line)
    }
    expect(cellIds(saved).map((id, i) => (ids[i] === '*' ? '*' : id))).toEqual(ids)
  })

  it.each([
    { minor: '6.0', written: '"nbformat_minor": 6.0' },
    { minor: '1e1', written: '"nbformat_minor": 1e1' },
    { minor: '5.0', written: '"nbformat_minor": 5.0' },
    { minor: '4.0', written: '"nbformat_minor": 5' },
    { minor: '4', written: '"nbformat_minor": 5' }
  ])(
    'when adding cell ids, an nbformat_minor of $minor ends up as $written',
    ({ minor, written }) => {
      const input = pythonWritten
        .replaceAll(/ *"id": "c\d",\n/g, '')
        .replace('"nbformat_minor": 5', `"nbformat_minor": ${minor}`)
      expect(withIpynbCellIds(input)).toContain(`${written}\n`)
    }
  )

  it('still writes the edited source and leaves ordinary numbers as numbers', () => {
    const saved: { cells: { source: string[]; execution_count: number }[] } = JSON.parse(
      updateIpynbCellSource(pythonWritten, 0, 'x = 10\ny = 2')
    )
    expect(saved.cells[0].source).toEqual(['x = 10\n', 'y = 2'])
    expect(saved.cells[0].execution_count).toBe(3)
    expect(saved.cells[1].execution_count).toBe(4)
  })

  it('writes a notebook of ordinary numbers exactly as before', () => {
    const plain = pythonWritten.replace(/1e-05|2\.0|12345678901234567890|1000\.0|1e-10/g, '7')
    expect(updateIpynbCellSource(plain, 0, 'x = 1\n')).toBe(plain)
  })
})
