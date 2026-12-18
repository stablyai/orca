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
})
