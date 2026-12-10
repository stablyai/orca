// Segment CJK runs into overlapping bigrams so SQLite FTS5's unicode61 tokenizer can match CJK substrings.

const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu

export function hasCjkText(text: string): boolean {
  return CJK_CHAR.test(text)
}

export function isSingleCjkChar(term: string): boolean {
  if (!CJK_CHAR.test(term)) {
    return false
  }
  return [...term].length === 1
}

function isCjkBigram(term: string): boolean {
  const chars = [...term]
  return chars.length === 2 && CJK_CHAR.test(chars[0]!) && CJK_CHAR.test(chars[1]!)
}

/** Emit ordered bigrams per CJK run plus a trailing unigram so single-character prefix queries match run endings. */
export function cjkBigramTerms(text: string, limit = 8000): string[] {
  if (limit <= 0 || !CJK_CHAR.test(text)) {
    return []
  }
  const out: string[] = []
  CJK_RUN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = CJK_RUN.exec(text)) !== null) {
    const chars = [...match[0]]
    if (chars.length === 1) {
      out.push(chars[0]!)
      if (out.length >= limit) {
        return out
      }
      continue
    }
    for (let i = 0; i < chars.length - 1; i += 1) {
      out.push(chars[i]! + chars[i + 1]!)
      if (out.length >= limit) {
        return out
      }
    }
    out.push(chars.at(-1)!)
    if (out.length >= limit) {
      return out
    }
  }
  return out
}

export function cjkBigramText(text: string, limit?: number): string {
  if (!CJK_CHAR.test(text) || (limit !== undefined && limit <= 0)) {
    return ''
  }
  return cjkBigramTerms(text, limit).join(' ')
}

/** Expand CJK runs inside a single query token into bigrams while keeping non-CJK segments intact. */
export function expandCjkToken(token: string): string[] {
  if (!CJK_CHAR.test(token)) {
    return [token]
  }
  const out: string[] = []
  let lastIndex = 0
  CJK_RUN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = CJK_RUN.exec(token)) !== null) {
    if (match.index > lastIndex) {
      const prefix = token.slice(lastIndex, match.index)
      if (/[\p{L}\p{N}\p{Co}]/u.test(prefix)) {
        out.push(prefix)
      }
    }
    const chars = [...match[0]]
    if (chars.length === 1) {
      out.push(chars[0]!)
    } else {
      for (let i = 0; i < chars.length - 1; i += 1) {
        out.push(chars[i]! + chars[i + 1]!)
      }
    }
    lastIndex = match.index + match[0].length
  }
  if (lastIndex < token.length) {
    const suffix = token.slice(lastIndex)
    if (/[\p{L}\p{N}\p{Co}]/u.test(suffix)) {
      out.push(suffix)
    }
  }
  return out
}

/** Merge overlapping CJK bigrams back into contiguous query phrases for source-text snippet highlighting. */
export function reconstructCjkHighlights(terms: readonly string[]): string[] {
  const merged: string[] = []
  let currentChars: string[] | null = null
  const flush = (): void => {
    if (currentChars !== null) {
      merged.push(currentChars.join(''))
      currentChars = null
    }
  }
  for (const term of terms) {
    if (isCjkBigram(term)) {
      const chars = [...term]
      if (currentChars !== null && currentChars.at(-1) === chars[0]) {
        currentChars.push(chars[1]!)
      } else {
        flush()
        currentChars = chars
      }
      continue
    }
    flush()
    if (term.length > 0) {
      merged.push(term)
    }
  }
  flush()
  return [...new Set(merged)]
}
