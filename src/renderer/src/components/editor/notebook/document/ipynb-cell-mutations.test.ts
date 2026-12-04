import { expect, it } from 'vitest'
import { selectHiddenNotebookOutputs } from '../outputs/ipynb-output-draw-budget'
import { updateIpynbCellSource } from './ipynb-cell-mutations'
import { parseIpynb } from './ipynb-parse'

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
