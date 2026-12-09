import { expect, it } from 'vitest'
import { parseAnsiSegments } from './ipynb-ansi'

it('shares SGR state across the seven-bit and C1 CSI encodings', () => {
  expect(parseAnsiSegments('\u009b31mred\u001b[0mplain')).toEqual([
    { fg: 1, text: 'red' },
    { text: 'plain' }
  ])
})

it('ignores SGR inside an OSC title before styling visible text', () => {
  expect(parseAnsiSegments('\u001b]0;title\u009b31mhidden\u0007plain')).toEqual([{ text: 'plain' }])
})
