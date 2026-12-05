// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { parseIpynb } from '../document/ipynb-parse'
import { IpynbCellOutputs } from './IpynbCellOutputs'

afterEach(cleanup)

const [cell] = parseIpynb(
  JSON.stringify({
    cells: [
      {
        cell_type: 'code',
        id: 'train',
        metadata: {},
        execution_count: 3,
        source: ['train()'],
        outputs: [
          { output_type: 'stream', name: 'stdout', text: ['epoch 1\n'] },
          { output_type: 'display_data', metadata: {}, data: { 'image/png': 'iVBORw0KGgo=' } },
          { output_type: 'stream', name: 'stdout', text: ['epoch 2\n'] }
        ]
      }
    ]
  })
).cells

it('reads a hidden output as a notice in its place, with no extra focus stop', () => {
  const { container } = render(
    <IpynbCellOutputs cell={cell} hiddenOutputs={new Set([cell.outputs[1]])} />
  )
  const text = container.textContent ?? ''
  const notice =
    "Output not shown: this notebook has too much output to draw. It's kept in the file."
  // Screen readers read in DOM order: the notice sits between the outputs around it.
  expect(text.indexOf('epoch 1')).toBeLessThan(text.indexOf(notice))
  expect(text.indexOf(notice)).toBeLessThan(text.indexOf('epoch 2'))
  expect(container.querySelector('img')).toBeNull()
  // Plain text, as output text is: nothing for the keyboard to reach and nothing hidden from assistive tech.
  expect(
    container.querySelector('button, a[href], input, [tabindex], [role], [aria-hidden]')
  ).toBeNull()
})
