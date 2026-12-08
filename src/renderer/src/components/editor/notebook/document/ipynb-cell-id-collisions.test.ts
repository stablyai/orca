import { expect, it } from 'vitest'
import { withIpynbCellIds } from './ipynb-cell-mutations'
import { parseIpynb } from './ipynb-parse'
import { getIpynbCellKey } from './ipynb-source-drafts'

it('gives copied cells distinct execution keys before starting a run', () => {
  const content = JSON.stringify({
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {},
    cells: [
      {
        id: 'copied-cell',
        cell_type: 'code',
        metadata: {},
        source: ['print(1)'],
        outputs: [],
        execution_count: null
      },
      {
        id: 'copied-cell',
        cell_type: 'code',
        metadata: {},
        source: ['print(2)'],
        outputs: [],
        execution_count: null
      }
    ]
  })

  const upgraded = withIpynbCellIds(content)
  const { cells } = parseIpynb(upgraded)

  expect(getIpynbCellKey(cells[0], 0)).toBe('copied-cell')
  expect(getIpynbCellKey(cells[1], 1)).not.toBe('copied-cell')
  expect(cells.map((cell) => cell.source)).toEqual(['print(1)', 'print(2)'])
  expect(withIpynbCellIds(upgraded)).toBe(upgraded)
})
