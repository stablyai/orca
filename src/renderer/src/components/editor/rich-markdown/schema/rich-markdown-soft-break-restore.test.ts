import { describe, expect, it } from 'vitest'
import { findRewrittenSoftBreaks, type TextRange } from './rich-markdown-soft-break-restore'

const at = (offset: number): TextRange => ({ from: offset, to: offset })

/** The text the document ends up with once the rewritten breaks are put back. */
function restored(before: string, selection: TextRange, after: string, caret: TextRange): string {
  let text = after
  for (const restore of findRewrittenSoftBreaks(before, after, selection, caret).toReversed()) {
    text = text.slice(0, restore.from) + restore.text + text.slice(restore.to)
  }
  return text
}

// Every `after` string below is what Chromium 156 left in a `white-space: normal` paragraph for that edit.
describe('findRewrittenSoftBreaks', () => {
  const wrapped = 'so it\nshould stay'

  it('puts back the break beside a typed letter', () => {
    expect(restored(wrapped, at(6), 'so it rshould stay', at(7))).toBe('so it\nrshould stay')
    expect(restored(wrapped, at(5), 'so itr should stay', at(6))).toBe('so itr\nshould stay')
  })

  it('puts back the indentation that follows the break', () => {
    expect(restored('so it\n  should stay', at(8), 'so it rshould stay', at(7))).toBe(
      'so it\n  rshould stay'
    )
  })

  it('puts back the break beside a deleted letter or word', () => {
    expect(restored(wrapped, at(7), 'so it hould stay', at(6))).toBe('so it\nhould stay')
    expect(restored(wrapped, at(4), 'so i should stay', at(4))).toBe('so i\nshould stay')
    expect(restored(wrapped, at(12), 'so it\u00a0 stay', at(6))).toBe('so it\n\u00a0stay')
  })

  it('lets the user delete or replace the break itself', () => {
    expect(restored(wrapped, at(6), 'so itshould stay', at(5))).toBe('so itshould stay')
    expect(restored(wrapped, at(5), 'so itshould stay', at(5))).toBe('so itshould stay')
    expect(restored(wrapped, { from: 5, to: 6 }, 'so it should stay', at(6))).toBe(
      'so it should stay'
    )
    expect(restored(wrapped, { from: 3, to: 8 }, 'so xould stay', at(4))).toBe('so xould stay')
  })

  it('keeps a word typed at the end of a line on that line', () => {
    const spaced = restored(wrapped, at(5), 'so it\u00a0 should stay', at(6))
    expect(spaced).toBe('so it\u00a0\nshould stay')
    expect(restored(spaced, at(6), 'so it r should stay', at(7))).toBe('so it r\nshould stay')
    expect(restored(spaced, at(6), 'so it should stay', at(5))).toBe(wrapped)
  })

  it('treats a space typed at the start of a line as the break that is already there', () => {
    expect(restored(wrapped, at(6), 'so it\u00a0 should stay', at(7))).toBe(wrapped)
  })

  it('never leaves whitespace that collapses at the caret, which the next key would delete', () => {
    expect(restored('so it\nr\nstay', at(7), 'so it\u00a0 stay', at(6))).toBe('so it\n\u00a0stay')
    expect(restored('so it\nr', at(7), 'so it\u00a0', at(6))).toBe('so it\u00a0')
    expect(restored('so it\u00a0\nstay', at(6), 'so it\u00a0 \u00a0stay', at(7))).toBe(
      'so it\u00a0\u00a0\nstay'
    )
  })

  it('finds nothing when the browser left the breaks alone', () => {
    expect(findRewrittenSoftBreaks('a\nb\nc d\ne', 'a\nb\nchi d\ne', at(5), at(7))).toEqual([])
    expect(findRewrittenSoftBreaks('a\nb\nc', 'a\nbx c', at(3), at(4))).toEqual([
      { from: 4, to: 5, text: '\n' }
    ])
  })
})
