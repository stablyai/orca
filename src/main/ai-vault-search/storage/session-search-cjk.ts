import { escapeRegex } from '../../../shared/text/regex-escaping'
import { codePointWidthAt } from '../../../shared/text/surrogate-safe-text-slice'

const CJK_CHAR =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3005\u30FC\uFF70]/u
const CJK_POINTS = new RegExp(CJK_CHAR.source, 'gu')
const MIXED_TOKEN_POINT = /[\p{L}\p{N}\p{M}\p{Co}_./+-]/u
export const CJK_TOKEN_SEPARATOR = '\uE002'
const MIXED_TOKEN = new RegExp(`${MIXED_TOKEN_POINT.source}+`, 'gu')

export function hasCjk(text: string): boolean {
  return CJK_CHAR.test(text)
}

function codePointStart(text: string, offset: number): number {
  return offset > 0 && codePointWidthAt(text, offset - 1) === 2 ? offset - 1 : offset
}

function isNonCjkTokenPointAt(text: string, offset: number): boolean {
  const codePoint = text.codePointAt(offset)
  if (codePoint === undefined) {
    return false
  }
  const point = String.fromCodePoint(codePoint)
  return MIXED_TOKEN_POINT.test(point) && !hasCjk(point)
}

function cutsNonCjkToken(text: string, offset: number): boolean {
  return (
    isNonCjkTokenPointAt(text, codePointStart(text, offset - 1)) &&
    isNonCjkTokenPointAt(text, offset)
  )
}

// Avoid creating partial words on either side of a hard cut.
export function cjkChunkBridge(text: string, cut: number, overlap: number): string | undefined {
  let start = codePointStart(text, Math.max(0, cut - overlap))
  let end = codePointStart(text, Math.min(text.length, cut + overlap))
  if (!hasCjk(text.slice(start, end))) {
    return undefined
  }
  while (start < cut && cutsNonCjkToken(text, start)) {
    start += codePointWidthAt(text, start)
  }
  while (end > cut && cutsNonCjkToken(text, end)) {
    end = codePointStart(text, end - 1)
  }
  return start < cut && end > cut ? text.slice(start, end) : undefined
}

// The index and each quoted search term must use the same code point boundaries.
export function splitCjk(text: string): string {
  return text.normalize('NFC').replace(CJK_POINTS, ' $& ').replaceAll(/ +/g, ' ').trim()
}

export function cjkMessageTokens(text: string): string {
  // unicode61 indexes this private-use character, so phrases cannot jump over punctuation.
  return Array.from(text.matchAll(MIXED_TOKEN), ([token]) => splitCjk(token)).join(
    ` ${CJK_TOKEN_SEPARATOR} `
  )
}

// Preserve offsets in NFC text while matching SQLite's folded Latin accents.
export function foldCjkSnippetText(text: string): string {
  return text.replace(/[\u00C0-\u024F\u1E00-\u1EFF]/g, (point) => point.normalize('NFD')[0]!)
}

export function cjkSnippetPattern(terms: readonly string[]): RegExp {
  const word = `(?!${CJK_CHAR.source})${MIXED_TOKEN_POINT.source}`
  const alternatives = [...new Set(terms)]
    .sort((a, b) => b.length - a.length)
    .map((term) => {
      const points = Array.from(foldCjkSnippetText(term.normalize('NFC')))
      const left = hasCjk(points[0]!) ? '' : `(?<!${word})`
      const right = hasCjk(points.at(-1)!) ? '' : `(?!${word})`
      return left + escapeRegex(points.join('')) + right
    })
  return new RegExp(alternatives.join('|'), 'giu')
}
