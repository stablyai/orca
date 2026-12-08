import { expect, it } from 'vitest'
import { updateIpynbCellRun, updateIpynbCellRuns } from './ipynb-cell-mutations'

it('does not save late execution results into cells converted to text', () => {
  const content = JSON.stringify({
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {},
    cells: [
      { id: 'converted', cell_type: 'markdown', metadata: {}, source: ['Explanation'] },
      { id: 'raw', cell_type: 'raw', metadata: {}, source: ['Raw explanation'] },
      {
        id: 'code',
        cell_type: 'code',
        metadata: {},
        source: ['print(42)'],
        outputs: [],
        execution_count: null
      }
    ]
  })
  const outputs = [{ output_type: 'stream', name: 'stdout', text: '42\n' }]

  expect(updateIpynbCellRun(content, 0, outputs, 1)).toBe(content)
  const saved = JSON.parse(
    updateIpynbCellRuns(content, [
      { index: 0, outputs, executionCount: 1 },
      { index: 1, outputs, executionCount: 2 },
      { index: 2, outputs, executionCount: 3 }
    ])
  )
  expect(saved.cells).toEqual([
    { id: 'converted', cell_type: 'markdown', metadata: {}, source: ['Explanation'] },
    { id: 'raw', cell_type: 'raw', metadata: {}, source: ['Raw explanation'] },
    {
      id: 'code',
      cell_type: 'code',
      metadata: {},
      source: ['print(42)'],
      outputs: [{ output_type: 'stream', name: 'stdout', text: ['42\n'] }],
      execution_count: 3
    }
  ])
})
