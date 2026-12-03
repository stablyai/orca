import { describe, expect, it } from 'vitest'
import {
  codeInputSegments,
  completionWordAt,
  fitMaxLength,
  insideString,
  isCompletionWordChar,
  matchCompletions,
  normalizeDiagnosticOffsets,
  normalizeLineBreaks
} from './plugin-declarative-code-input-text'

describe('completionWordAt', () => {
  it('takes operators and dotted paths whole', () => {
    expect(completionWordAt('{ a: { $g', 9)).toEqual({ from: 7, word: '$g' })
    expect(completionWordAt('{ address.ci', 12)).toEqual({ from: 2, word: 'address.ci' })
    expect(completionWordAt('{ ', 2)).toEqual({ from: 2, word: '' })
  })

  it('steps back over whole code points outside the BMP, with UTF-16 offsets', () => {
    expect(completionWordAt('\u{10400}na', 4)).toEqual({ from: 0, word: '\u{10400}na' })
    expect(completionWordAt('{ a.\u{10400}$g', 8)).toEqual({ from: 2, word: 'a.\u{10400}$g' })
    // A lone surrogate is no letter, so the word stops after it.
    expect(completionWordAt('\udc00na', 3)).toEqual({ from: 1, word: 'na' })
  })

  it('keeps combining marks in the word', () => {
    expect(completionWordAt('cafe\u0301na', 7)).toEqual({ from: 0, word: 'cafe\u0301na' })
    expect(completionWordAt('{ a.e\u0301$g', 8)).toEqual({ from: 2, word: 'a.e\u0301$g' })
  })

  it('takes the word characters a plugin gives instead of `_$.`', () => {
    expect(completionWordAt('{ max-wi', 8, '-_')).toEqual({ from: 2, word: 'max-wi' })
    expect(completionWordAt('git --fo', 8, '-')).toEqual({ from: 4, word: '--fo' })
    // Without `.`, a dot ends the word, so `obj.` offers members rather than filtering on `obj.`.
    expect(completionWordAt('obj.', 4, '_')).toEqual({ from: 4, word: '' })
    expect(completionWordAt('obj.na', 6, '_')).toEqual({ from: 4, word: 'na' })
    expect(completionWordAt('a $g', 4, '')).toEqual({ from: 3, word: 'g' })
    expect(completionWordAt('@Inj', 4, '@')).toEqual({ from: 0, word: '@Inj' })
  })
})

describe('isCompletionWordChar', () => {
  it('counts letters, marks and digits always, and `_$.` only by default', () => {
    expect(['a', '\u0301', '7', '_', '$', '.'].every((c) => isCompletionWordChar(c))).toBe(true)
    expect(isCompletionWordChar('-')).toBe(false)
    expect(isCompletionWordChar('-', '-')).toBe(true)
    expect(isCompletionWordChar('.', '-')).toBe(false)
    expect(isCompletionWordChar('a', '')).toBe(true)
    // Compared by code point: half of a pair given in `wordChars` is not a word character.
    expect(isCompletionWordChar('\udc00', '\u{10400}')).toBe(false)
  })
})

describe('normalizeLineBreaks', () => {
  it('turns CRLF and lone CR into LF, as a textarea reports its value', () => {
    expect(normalizeLineBreaks('a\r\n$g\rb\nc')).toBe('a\n$g\nb\nc')
  })
})

describe('normalizeDiagnosticOffsets', () => {
  it('counts each CRLF before an offset once', () => {
    const at = (raw: string, from: number, to: number): [number, number] => {
      const [moved] = normalizeDiagnosticOffsets(raw, [{ from, to, message: 'x' }])
      return [moved!.from, moved!.to]
    }
    expect(at('a\r\nbad', 3, 6)).toEqual([2, 5])
    expect(at('a\r\nb\r\nc', 6, 7)).toEqual([4, 5])
    // Between CR and LF lands after the break; lone CR and LF already count once.
    expect(at('a\r\nb', 2, 4)).toEqual([2, 3])
    expect(at('a\rb\nc', 4, 5)).toEqual([4, 5])
  })
})

describe('fitMaxLength', () => {
  it('keeps what fits in the room left, without splitting a surrogate pair', () => {
    expect(fitMaxLength('total', 1)).toBe('t')
    expect(fitMaxLength('total', 9)).toBe('total')
    expect(fitMaxLength('total', -2)).toBe('')
    expect(fitMaxLength('a\u{10400}', 2)).toBe('a')
  })
})

describe('insideString', () => {
  it('is inside an open string only, past escapes, and a line break closes all but a backtick', () => {
    const quotes = `'"\``
    expect(insideString("{ a: 'sh", 8, quotes)).toBe(true)
    expect(insideString("{ a: 'x', b: tr", 15, quotes)).toBe(false)
    expect(insideString('{ a: "it\\"s', 11, quotes)).toBe(true)
    expect(insideString("{ a: 'x\n  b", 11, quotes)).toBe(false)
    expect(insideString('{ a: `x\n  b', 11, quotes)).toBe(true)
    expect(insideString("{ a: 'sh", 8, undefined)).toBe(false)
  })
})

describe('matchCompletions', () => {
  it('puts prefix matches before inner ones and drops the word already typed', () => {
    const items = [{ label: 'createdAt' }, { label: 'name' }, { label: 'surname' }, { label: 'na' }]
    expect(matchCompletions(items, 'na').map((item) => item.label)).toEqual(['name', 'surname'])
  })
})

describe('codeInputSegments', () => {
  it('cuts at diagnostic edges and the caret, keeping the earlier of two overlapping ranges', () => {
    expect(
      codeInputSegments(
        '{ a: tru }',
        [
          { from: 5, to: 8, message: 'x' },
          { from: 6, to: 9, message: 'y', tone: 'warning' }
        ],
        2
      )
    ).toEqual([
      { text: '{ ' },
      { text: 'a: ', caret: true },
      { text: 'tru', tone: 'danger' },
      { text: ' }' }
    ])
  })

  it('marks an empty range at the end with a space', () => {
    expect(codeInputSegments('{', [{ from: 1, to: 1, message: 'x' }], 1)).toEqual([
      { text: '{' },
      { text: ' ', tone: 'danger', caret: true }
    ])
  })
})
