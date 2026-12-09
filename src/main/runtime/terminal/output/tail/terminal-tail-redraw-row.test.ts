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

  it('keeps a cluster whose redraw arrives split across chunks', () => {
    const write = (row: ReturnType<typeof retainedRow>, column: number, text: string): void =>
      writeRetainedRow(row, column, text, 0, text.length)

    const status = retainedRow('\ud83d\udc68\u200d\ud83d\udcbb Working 45%', false)
    write(status, 0, '\ud83d\udc68')
    write(status, 2, '\u200d\ud83d\udcbb Working 46%')
    expect(retainedRowSnapshot(status)).toBe('\ud83d\udc68\u200d\ud83d\udcbb Working 46%')

    const toned = retainedRow('\ud83d\udc4d\ud83c\udffd ok', false)
    write(toned, 2, '\ud83c\udfff no')
    expect(retainedRowSnapshot(toned)).toBe('\ud83d\udc4d\ud83c\udfff no')

    const halves = retainedRow('\ud83d\ude00abc', false)
    write(halves, 1, '\ude01')
    expect(retainedRowSnapshot(halves)).toBe('\ud83d\ude01abc')
    write(halves, 0, '\ud83d')
    expect(retainedRowSnapshot(halves)).toBe('\ud83d\ude01abc')
    write(halves, 0, '\ud83e')
    expect(retainedRowSnapshot(halves)).toBe('\ud83e\ude01abc')

    // A mark written over a pair's low half would otherwise join the stranded high half.
    const marked = retainedRow('a\ud83c\uddfa b', false)
    write(marked, 2, '\ufe0fx')
    expect(retainedRowSnapshot(marked)).toBe('a \ufe0fxb')
  })
})
