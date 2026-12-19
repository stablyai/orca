import { describe, expect, it } from 'vitest'
import { parseAnsiSegments } from './ipynb-ansi'

describe('parseAnsiSegments', () => {
  it('applies color and underline styles written with colon subparameters', () => {
    expect(parseAnsiSegments('\u001b[38:2::255:85:85mred\u001b[4:3m under\u001b[0m')).toEqual([
      { fg: 'rgb(255, 85, 85)', text: 'red' },
      { fg: 'rgb(255, 85, 85)', underline: true, text: ' under' }
    ])
  })

  it('applies 256-color foreground written as 38:5:n', () => {
    expect(parseAnsiSegments('\u001b[38:5:196mred')).toEqual([
      { fg: 'rgb(255, 0, 0)', text: 'red' }
    ])
  })

  it('applies truecolor background written as 48:2:r:g:b without a colorspace id', () => {
    expect(parseAnsiSegments('\u001b[48:2:10:20:30mtext')).toEqual([
      { bg: 'rgb(10, 20, 30)', text: 'text' }
    ])
  })

  it('reads truecolor channels by position when trailing subparameters follow', () => {
    expect(parseAnsiSegments('\u001b[38:2:0:1:2:3:9:9:9mtext')).toEqual([
      { fg: 'rgb(1, 2, 3)', text: 'text' }
    ])
  })

  it('clears underline with 4:0', () => {
    expect(parseAnsiSegments('\u001b[4mon\u001b[4:0moff')).toEqual([
      { underline: true, text: 'on' },
      { underline: undefined, text: 'off' }
    ])
  })
})
