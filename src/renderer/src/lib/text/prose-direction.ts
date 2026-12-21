export const ARABIC_SCRIPT_LETTER = /(?=\p{Letter})\p{Script=Arabic}/u
const LATIN_LETTER = /\p{Script=Latin}/u
const WORD_CHAR = /[\p{L}\p{N}]/u
const CLOSERS: Record<string, string> = { '«': '»', '“': '”', '"': '"' }

/** Linear scan: each closer is looked up once and reused, so unmatched openers cannot rescan the tail. */
export function withoutQuotedSpans(text: string): string {
  const closeCache = new Map<string, number>()
  let lineEnd = -1
  const nextOf = (char: string, from: number): number => {
    const cached = closeCache.get(char)
    if (cached !== undefined && cached >= from) {
      return cached
    }
    const found = text.indexOf(char, from)
    const at = found === -1 ? Number.POSITIVE_INFINITY : found
    closeCache.set(char, at)
    return at
  }
  let out = ''
  let i = 0
  while (i < text.length) {
    const char = text[i]
    const closer = CLOSERS[char]
    // An ASCII quote right after a letter or digit is an inch mark, not an opening quote.
    const opens = closer !== undefined && !(char === '"' && i > 0 && WORD_CHAR.test(text[i - 1]))
    if (opens) {
      if (lineEnd < i) {
        const newline = text.indexOf('\n', i)
        lineEnd = newline === -1 ? Number.POSITIVE_INFINITY : newline
      }
      const close = nextOf(closer, i + 1)
      if (close < lineEnd) {
        out += ' '
        i = close + 1
        continue
      }
    }
    out += char
    i += 1
  }
  return out
}

/** A right-to-left letter counts unless it is only quoted inside an otherwise English sentence. */
export function hasProseLetter(text: string, letter: RegExp): boolean {
  if (!letter.test(text)) {
    return false
  }
  const outside = withoutQuotedSpans(text)
  return letter.test(outside) || !LATIN_LETTER.test(outside)
}

export function proseDirection(text: string): 'rtl' | 'auto' {
  return hasProseLetter(text, ARABIC_SCRIPT_LETTER) ? 'rtl' : 'auto'
}

export function proseDirectionProps(text: string): {
  dir: 'rtl' | 'ltr' | 'auto'
  style: { unicodeBidi: 'isolate' | 'plaintext' }
} {
  const prose = proseDirection(text)
  // Why: dir=auto would read a quoted Persian letter and flip an English-led line, so Latin-first lines read left to right.
  const first = withoutQuotedSpans(text).match(/\p{L}/u)?.[0]
  const dir = prose === 'rtl' ? 'rtl' : first && LATIN_LETTER.test(first) ? 'ltr' : 'auto'
  return { dir, style: { unicodeBidi: dir === 'auto' ? 'plaintext' : 'isolate' } }
}
