import { describe, expect, it } from 'vitest'
import {
  eraseRetainedRow,
  retainedRow,
  retainedRowSnapshot,
  writeRetainedRow
} from './terminal-tail-redraw-row'

// The emoji's two UTF-16 halves sit at columns 3 and 4.
const ROW = 'ab\u4e2d\u{1F642} done'

function erase(mode: number, column: number): string {
  const row = retainedRow(ROW, false)
  eraseRetainedRow(row, mode, column)
  return retainedRowSnapshot(row)
}

function write(column: number, text: string): string {
  const row = retainedRow(ROW, false)
  writeRetainedRow(row, column, text, 0, text.length)
  return retainedRowSnapshot(row)
}

describe('retained redraw rows', () => {
  it('erases the whole emoji when ESC[K lands on either half (#54245)', () => {
    expect(erase(0, 4)).toBe('ab\u4e2d')
    expect(erase(1, 3)).toBe('      done')
  })

  it('blanks the other half of an emoji that a write lands on (#54245)', () => {
    expect(write(4, 'x')).toBe('ab\u4e2d x done')
    expect(write(3, 'x')).toBe('ab\u4e2dx  done')
  })

  it('keeps ZWJ, skin-tone, flag, and combining grapheme clusters intact on erase and write', () => {
    const family = '👨\u200d👩\u200d👧\u200d👦'
    const zwjRow = `ab${family} done`

    const e0 = retainedRow(zwjRow, false)
    eraseRetainedRow(e0, 0, 5)
    expect(retainedRowSnapshot(e0)).toBe('ab')

    const e1 = retainedRow(zwjRow, false)
    eraseRetainedRow(e1, 1, 3)
    expect(retainedRowSnapshot(e1)).toBe(`${' '.repeat(2 + family.length)} done`)

    const w = retainedRow(zwjRow, false)
    writeRetainedRow(w, 5, 'x', 0, 1)
    expect(retainedRowSnapshot(w)).toBe(`ab   x${' '.repeat(family.length - 4)} done`)

    const accented = retainedRow('abe\u0301 done', false)
    eraseRetainedRow(accented, 0, 3)
    expect(retainedRowSnapshot(accented)).toBe('ab')
  })
})
