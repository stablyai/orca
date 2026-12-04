import { expect, it } from 'vitest'
import { updateIpynbCellSource } from './ipynb-cell-mutations'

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
