import { expect, it } from 'vitest'
import { parseIpynb } from '../document/ipynb-parse'
import { prettyJsonLength, selectHiddenNotebookOutputs } from './ipynb-output-draw-budget'

function notebook(outputs: unknown[][]): string {
  return `${JSON.stringify(
    {
      cells: outputs.map((cellOutputs, index) => ({
        cell_type: 'code',
        id: `c${index}`,
        metadata: {},
        execution_count: index + 1,
        source: [],
        outputs: cellOutputs
      })),
      metadata: {},
      nbformat: 4,
      nbformat_minor: 5
    },
    null,
    1
  )}\n`
}

const stream = (chars: number) => ({
  output_type: 'stream',
  name: 'stdout',
  text: 'x'.repeat(chars)
})
const image = (chars: number) => ({
  output_type: 'display_data',
  metadata: {},
  data: { 'image/png': 'A'.repeat(chars), 'text/plain': ['<Figure>'] }
})

it('draws every output of a notebook no larger than the budget', () => {
  const content = notebook([
    [stream(4000), image(9000), { output_type: 'stream', name: 'stderr', text: ['a', 'b', 'c'] }],
    [
      {
        output_type: 'error',
        ename: 'ValueError',
        evalue: 'bad',
        traceback: ['\u001b[31mValueError\u001b[0m', 'bad']
      },
      {
        output_type: 'execute_result',
        execution_count: 2,
        metadata: {},
        data: { 'text/html': ['<b>', 'hi</b>'], 'text/plain': ['hi'] }
      },
      { output_type: 'display_data', metadata: {}, data: { 'application/json': { a: [1, 2] } } }
    ]
  ])
  expect(selectHiddenNotebookOutputs(parseIpynb(content).cells, content.length)).toBeNull()
})

it('hides whole outputs past the budget in document order and keeps drawing ones that fit', () => {
  const { cells } = parseIpynb(
    notebook([
      [stream(600), image(500)],
      [stream(300), stream(150)]
    ])
  )
  const hidden = selectHiddenNotebookOutputs(cells, 1000)

  // 600 fits; the 500-char image does not; 300 fits in the remaining 400; 150 does not.
  expect(cells.flatMap((cell) => cell.outputs.map((output) => hidden?.has(output)))).toEqual([
    false,
    true,
    false,
    true
  ])
})

it('measures JSON output as drawn and stops once it is over the budget', () => {
  const value = {
    name: 'r\u00e9sum\u00e9 "quoted"\n\u0001',
    rows: [1, -2.5, 1e21, true, false, null, [], {}, [[{ deep: ['x'] }]]],
    empty: {},
    skipped: undefined,
    held: [undefined, () => 1]
  }
  const drawn = JSON.stringify(value, null, 2).length
  expect(prettyJsonLength(value, drawn)).toBe(drawn)
  expect(prettyJsonLength(value, drawn - 1)).toBe(Number.POSITIVE_INFINITY)

  const content = notebook([
    [
      {
        output_type: 'display_data',
        metadata: {},
        data: { 'application/json': { table: 'x'.repeat(2000), more: 1 } }
      },
      stream(10)
    ]
  ])
  const { cells } = parseIpynb(content)
  const [json] = cells[0].outputs
  const item = json.kind === 'display' ? json.items[0] : undefined
  if (item?.value !== null && typeof item?.value === 'object') {
    // Reading on past the budget would throw here.
    Object.defineProperty(item.value, 'more', {
      enumerable: true,
      get: () => {
        throw new Error('measured past the budget')
      }
    })
  }
  const hidden = selectHiddenNotebookOutputs(cells, 1000)
  expect(cells[0].outputs.map((output) => hidden?.has(output))).toEqual([true, false])
})
