import { describe, expect, it } from 'vitest'
import { parseAnsiSegments } from '@/components/editor/notebook/outputs/ipynb-ansi'
import { settleCarriageSegments } from './tsp-carriage-controls'

const RED = '\u001b[31m'
const RESET = '\u001b[0m'
const settle = (text: string): readonly unknown[] => settleCarriageSegments(parseAnsiSegments(text))

describe('settleCarriageSegments', () => {
  it('overwrites display cells in place, keeping untouched cells and each cell its style', () => {
    expect(settle('10%\r50%\r100%\nab\bc')).toEqual([
      { text: '100%' },
      { text: '\n' },
      { text: 'ac' }
    ])
    expect(settle('abc\rX')).toEqual([{ text: 'Xbc' }])
    expect(settle(`A${RESET}\bB`)).toEqual([{ text: 'B' }])
    expect(settle(`${RED}10%\r50%${RESET}`)).toEqual([{ fg: 1, text: '50%' }])
    expect(settle(`${RED}abc${RESET}\rX`)).toEqual([{ text: 'X' }, { fg: 1, text: 'bc' }])
    // A combining mark stays on its base cell; a wide grapheme takes two columns.
    expect(settle('e\u0301\bX')).toEqual([{ text: 'X' }])
    expect(settle('e\u0301z\rX')).toEqual([{ text: 'Xz' }])
    expect(settle(`e${RED}\u0301\bX`)).toEqual([{ fg: 1, text: 'X' }])
    expect(settle('日本\rX')).toEqual([{ text: 'X 本' }])
    // Styles are per cell, not replayed history: output stays as long as the visible text.
    const repeated = settleCarriageSegments(parseAnsiSegments(`${`${RED}X`.repeat(8000)}\r`))
    expect(repeated.reduce((length, segment) => length + segment.text.length, 0)).toBe(8000)
  })
})
