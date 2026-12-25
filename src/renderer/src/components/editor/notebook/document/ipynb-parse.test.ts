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

it('ranks text/latex ahead of text/markdown and text/plain while keeping html and images richer', () => {
  const document = JSON.stringify({
    cells: [
      {
        cell_type: 'code',
        source: 'expr',
        outputs: [
          {
            output_type: 'execute_result',
            execution_count: 1,
            data: {
              'text/plain': '(x**2 + 1)/2',
              'text/markdown': '**expr**',
              'text/latex': '$$\\frac{x^2 + 1}{2}$$'
            }
          },
          {
            output_type: 'display_data',
            data: {
              'text/latex': '$x$',
              'image/png': 'iVBORw0KGgo=',
              'text/html': '<p>x</p>'
            }
          }
        ]
      }
    ]
  })
  const [cell] = parseIpynb(document).cells
  expect(cell.outputs).toMatchObject([
    { items: [{ mime: 'text/latex' }, { mime: 'text/markdown' }, { mime: 'text/plain' }] },
    { items: [{ mime: 'text/html' }, { mime: 'image/png' }, { mime: 'text/latex' }] }
  ])
})
