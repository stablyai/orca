import { expect, it } from 'vitest'
import { parseIpynb } from '../document/ipynb-parse'
import {
  MAX_MEASURED_JSON_DEPTH,
  prettyJsonLength,
  selectHiddenNotebookOutputs
} from './ipynb-output-draw-budget'
import { ipynbOutputItemText } from './ipynb-mime-value'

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

const throwsWhenEnumerated = new Proxy(
  {},
  {
    ownKeys: () => {
      throw new Error('enumerated with no budget left')
    }
  }
)

it('hides JSON output with no budget left without reading its keys', () => {
  expect(prettyJsonLength(throwsWhenEnumerated, 0)).toBe(Number.POSITIVE_INFINITY)
  expect(prettyJsonLength(throwsWhenEnumerated, 1)).toBe(Number.POSITIVE_INFINITY)
  expect(prettyJsonLength({}, 2)).toBe(2)
})

it('stops measuring a wide object once it is over the budget', () => {
  const wide: Record<string, unknown> = {}
  for (let key = 0; key < 100_000; key += 1) {
    wide[`k${key}`] = key
  }
  // Reading on to the last key would throw.
  Object.defineProperty(wide, 'last', {
    enumerable: true,
    get: () => {
      throw new Error('measured past the budget')
    }
  })
  expect(prettyJsonLength(wide, 1000)).toBe(Number.POSITIVE_INFINITY)
})

it('measures deep JSON without recursion and hides JSON nested past the depth cap', () => {
  const nest = (depth: number): unknown => {
    let node: unknown = 'leaf'
    for (let level = 0; level < depth; level += 1) {
      node = level % 2 === 0 ? [node] : { child: node }
    }
    return node
  }
  const allowed = nest(MAX_MEASURED_JSON_DEPTH)
  expect(prettyJsonLength(allowed, Number.MAX_SAFE_INTEGER)).toBe(
    JSON.stringify(allowed, null, 2).length
  )
  expect(prettyJsonLength(nest(MAX_MEASURED_JSON_DEPTH + 1), Number.MAX_SAFE_INTEGER)).toBe(
    Number.POSITIVE_INFINITY
  )
  // Far deeper than the call stack allows: JSON.stringify throws here, measuring does not.
  const tooDeep = nest(1_000_000)
  expect(() => JSON.stringify(tooDeep)).toThrow(RangeError)
  expect(prettyJsonLength(tooDeep, Number.MAX_SAFE_INTEGER)).toBe(Number.POSITIVE_INFINITY)
})

it('counts escaped strings exactly and stops scanning one past the budget', () => {
  const escapes = 'tab\t "q" \\ \u0001\u001f \u2028 \ud83d\ude00 lone \ud83d end \ude00'
  for (const value of [{ [escapes]: escapes }, [escapes, '', '\u0000']]) {
    const drawn = JSON.stringify(value, null, 2).length
    expect(prettyJsonLength(value, drawn)).toBe(drawn)
    expect(prettyJsonLength(value, drawn - 1)).toBe(Number.POSITIVE_INFINITY)
  }
  // Each control character is written as six; the raw length alone would fit.
  const controls = { text: '\u0001'.repeat(1000) }
  expect(prettyJsonLength(controls, 3000)).toBe(Number.POSITIVE_INFINITY)
})

it('charges number and boolean output as the view draws it', () => {
  const scalar = (value: number | boolean) => ({
    output_type: 'execute_result',
    execution_count: 1,
    metadata: {},
    data: { 'text/plain': value }
  })
  const { cells } = parseIpynb(notebook([[stream(990), scalar(12345), scalar(-0.5), scalar(true)]]))
  const drawn = (budget: number) =>
    cells[0].outputs.map((output) => !selectHiddenNotebookOutputs(cells, budget)?.has(output))
  // 990 + '12345' + '-0.5' + 'true' = 1003 characters.
  expect(drawn(1003)).toEqual([true, true, true, true])
  expect(drawn(1002)).toEqual([true, true, true, false])
  expect(drawn(994)).toEqual([true, false, true, false])
})

it('charges a JSON mime array as the JSON text the view draws, not as joined lines', () => {
  const display = (mime: string, value: unknown) => ({
    output_type: 'display_data',
    metadata: {},
    data: { [mime]: value }
  })
  const numbers = Array.from({ length: 200 }, (_, index) => index * 1000)
  const lines = ['first line\n', 'second line']
  const { cells } = parseIpynb(
    notebook([
      [
        display('application/json', numbers),
        display('application/vnd.custom+json', 'a JSON string'),
        display('model/gltf+json', lines)
      ]
    ])
  )
  const drawnText = cells[0].outputs.map((output) => {
    const item = output.kind === 'display' ? output.items[0] : undefined
    return item ? ipynbOutputItemText(item.mime, item.value) : ''
  })
  // The numbers draw as indented JSON; joined as lines they would count as no text at all.
  expect(drawnText[0]).toBe(JSON.stringify(numbers, null, 2))
  const total = drawnText.reduce((sum, text) => sum + text.length, 0)
  const drawn = (budget: number) =>
    cells[0].outputs.map((output) => !selectHiddenNotebookOutputs(cells, budget)?.has(output))
  expect(drawn(total)).toEqual([true, true, true])
  expect(drawn(total - 1)).toEqual([true, true, false])
  expect(drawn(drawnText[0].length - 1)).toEqual([false, true, true])
})
