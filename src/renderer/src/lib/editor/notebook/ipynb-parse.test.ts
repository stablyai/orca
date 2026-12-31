import { expect, it } from 'vitest'
import { parseIpynb } from './ipynb-parse'

it('joins source and stream fragments exactly while keeping traceback lines separate', () => {
  const document = JSON.stringify({
    cells: [
      {
        cell_type: 'code',
        source: ['n = ', '2\r', '\nprint(n)'],
        outputs: [
          { output_type: 'stream', text: ['he', 'llo'] },
          { output_type: 'error', traceback: ['first', 'last'] }
        ]
      }
    ]
  })
  const [cell] = parseIpynb(document).cells
  expect(cell.source).toBe('n = 2\nprint(n)')
  expect(cell.outputs).toMatchObject([{ text: 'hello' }, { traceback: 'first\nlast' }])
})
