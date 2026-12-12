// Segment CJK runs into overlapping bigrams so SQLite FTS5's unicode61 tokenizer can match CJK substrings.

// Include Japanese prolonged sound mark (ー) and CJK iteration mark (々) so words like サーバー stay intact.
const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u30FC\u3005]/u
const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u30FC\u3005]+/gu

export function hasCjkText(text: string): boolean {
  return CJK_CHAR.test(text)
}

const TOKEN_RUN = /[\p{L}\p{N}\p{M}\p{Co}_./+-]+/gu
const HAS_WORD_CHAR = /[\p{L}\p{N}\p{Co}]/u

/** Emit ordered bigrams per CJK run (plus trailing unigram) and preserve non-CJK tokens in CJK text. */
export function cjkBigramTerms(text: string, limit = 8000): string[] {
  if (limit <= 0 || !CJK_CHAR.test(text)) {
    return []
  }
  const out: string[] = []
  TOKEN_RUN.lastIndex = 0
  let tokenMatch: RegExpExecArray | null
  while ((tokenMatch = TOKEN_RUN.exec(text)) !== null) {
    const token = tokenMatch[0]
    if (!CJK_CHAR.test(token)) {
      if (HAS_WORD_CHAR.test(token)) {
        out.push(token)
        if (out.length >= limit) {
          return out
        }
      }
      continue
    }
    let lastIndex = 0
    CJK_RUN.lastIndex = 0
    let cjkMatch: RegExpExecArray | null
    while ((cjkMatch = CJK_RUN.exec(token)) !== null) {
      if (cjkMatch.index > lastIndex) {
        const prefix = token.slice(lastIndex, cjkMatch.index)
        if (HAS_WORD_CHAR.test(prefix)) {
          out.push(prefix)
          if (out.length >= limit) {
            return out
          }
        }
      }
      const chars = [...cjkMatch[0]]
      if (chars.length === 1) {
        out.push(chars[0]!)
        if (out.length >= limit) {
          return out
        }
      } else {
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
      lastIndex = cjkMatch.index + cjkMatch[0].length
    }
    if (lastIndex < token.length) {
      const suffix = token.slice(lastIndex)
      if (HAS_WORD_CHAR.test(suffix)) {
        out.push(suffix)
        if (out.length >= limit) {
          return out
        }
      }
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

export type SplitMixedCjkToken = {
  cjkRuns: string[]
  nonCjkParts: string[]
}

/** Split a query token into its contiguous CJK runs and non-CJK segments. */
export function splitMixedCjkToken(token: string): SplitMixedCjkToken {
  const cjkRuns: string[] = []
  const nonCjkParts: string[] = []
  let lastIndex = 0
  CJK_RUN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = CJK_RUN.exec(token)) !== null) {
    if (match.index > lastIndex) {
      const prefix = token.slice(lastIndex, match.index)
      if (/[\p{L}\p{N}\p{Co}]/u.test(prefix)) {
        nonCjkParts.push(prefix)
      }
    }
    cjkRuns.push(match[0])
    lastIndex = match.index + match[0].length
  }
  if (lastIndex < token.length) {
    const suffix = token.slice(lastIndex)
    if (/[\p{L}\p{N}\p{Co}]/u.test(suffix)) {
      nonCjkParts.push(suffix)
    }
  }
  return { cjkRuns, nonCjkParts }
}

/** Build an atomic FTS5 expression for one contiguous CJK run (never split across fallback OR). */
export function cjkRunToFtsExpression(run: string): string {
  const chars = [...run]
  if (chars.length === 1) {
    const escaped = chars[0]!.replaceAll('"', '""')
    return `"${escaped}"*`
  }
  const bigrams: string[] = []
  for (let i = 0; i < chars.length - 1; i += 1) {
    bigrams.push(chars[i]! + chars[i + 1]!)
  }
  return `"${bigrams.join(' ').replaceAll('"', '""')}"`
}
