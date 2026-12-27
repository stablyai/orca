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

it('keeps the display size a retina image output asks for', () => {
  const document = JSON.stringify({
    cells: [
      {
        cell_type: 'code',
        source: '',
        outputs: [
          {
            output_type: 'display_data',
            data: { 'image/png': 'AAAA', 'text/plain': '<Figure>' },
            metadata: { 'image/png': { width: 257, height: 182 }, needs_background: 'light' }
          },
          {
            output_type: 'execute_result',
            data: { 'image/png': 'AAAA' },
            metadata: { 'image/png': { width: 160, height: '40' } }
          }
        ]
      }
    ]
  })
  const [figure, sized] = parseIpynb(document).cells[0].outputs
  expect(figure).toMatchObject({
    items: [{ mime: 'image/png', width: 257, height: 182 }, { mime: 'text/plain' }]
  })
  expect(sized).toMatchObject({ items: [{ width: 160, height: undefined }] })
})
