import { describe, expect, it } from 'vitest'
import { NOTEBOOK_RAW_TEXT_MAX_CHARS } from '../../../../../../shared/editor/notebooks/notebook-size-limits'
import type { IpynbCell, IpynbOutput } from '../document/ipynb-parse'
import { cellsPastOutputDrawBudget } from './ipynb-output-draw-budget'

const MiB = 1024 * 1024

function cell(output: IpynbOutput): IpynbCell {
  return {
    id: null,
    kind: 'code',
    language: 'python',
    source: '',
    executionCount: 1,
    editable: true,
    deletable: true,
    outputs: [output]
  }
}

const stream = (chars: number): IpynbCell =>
  cell({ kind: 'stream', name: 'stdout', text: 'x'.repeat(chars) })
const image = (chars: number): IpynbCell =>
  cell({
    kind: 'display',
    outputType: 'display_data',
    executionCount: 1,
    items: [
      { mime: 'image/png', value: 'A'.repeat(chars) },
      { mime: 'text/plain', value: '<Figure>' }
    ]
  })

describe('cellsPastOutputDrawBudget', () => {
  it('draws every output of a notebook within the text file limit', () => {
    const cells = [stream(30 * MiB), image(30 * MiB)]
    expect(cellsPastOutputDrawBudget(NOTEBOOK_RAW_TEXT_MAX_CHARS, cells).size).toBe(0)
  })

  it('hides, in cell order, outputs past the budget of a larger notebook', () => {
    const cells = [stream(30 * MiB), image(30 * MiB), stream(10 * MiB), image(15 * MiB)]
    const hidden = cellsPastOutputDrawBudget(NOTEBOOK_RAW_TEXT_MAX_CHARS + 1, cells)
    // The second cell does not fit; the smaller third still does, and then the budget is spent.
    expect(cells.map((c) => hidden.has(c))).toEqual([false, true, false, true])
  })
})
