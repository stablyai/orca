// CJK bigram + boundary-preserving shadow tokenization so unicode61 FTS5 matches substrings across Chinese, Japanese, and Korean.

const CJK_CHAR =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3005\u30FC\uFF70]/u
const CJK_RUN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3005\u30FC\uFF70]+/gu
const MIXED_TOKEN = /[\p{L}\p{N}\p{M}\p{Co}_./+-]+/gu
const HAS_UNICODE61_TOKEN_CHAR = /[\p{L}\p{N}\p{Co}_./+-]/u

// Private-use barrier token indexed by unicode61 so adjacent shadow tokens cannot bridge punctuation/spaces.
export const CJK_TOKEN_SEPARATOR = '\uE002'

export type CjkSegment = { kind: 'cjk'; chars: string[] } | { kind: 'other'; text: string }

export type CjkQueryPart = { text: string; prefix: boolean }

export type CjkQueryParts =
  | { kind: 'prefix'; value: string }
  | { kind: 'exact'; value: string }
  | { kind: 'shadow-phrase'; parts: CjkQueryPart[] }

export function hasCjk(text: string): boolean {
  return CJK_CHAR.test(text)
}

function splitCjkSegments(token: string): CjkSegment[] {
  const normalized = token.normalize('NFC')
  const segments: CjkSegment[] = []
  CJK_RUN.lastIndex = 0
  let cursor = 0
  let match: RegExpExecArray | null
  while ((match = CJK_RUN.exec(normalized)) !== null) {
    if (match.index > cursor) {
      const other = normalized.slice(cursor, match.index)
      if (HAS_UNICODE61_TOKEN_CHAR.test(other)) {
        segments.push({ kind: 'other', text: other })
      }
    }
    segments.push({ kind: 'cjk', chars: Array.from(match[0]) })
    cursor = match.index + match[0].length
  }
  if (cursor < normalized.length) {
    const tail = normalized.slice(cursor)
    if (HAS_UNICODE61_TOKEN_CHAR.test(tail)) {
      segments.push({ kind: 'other', text: tail })
    }
  }
  return segments
}

/** Emit overlapping bigrams plus trailing unigram for every CJK run inside mixed tokens. */
export function cjkShadowText(text: string): string {
  if (!hasCjk(text)) {
    return ''
  }
  const tokens: string[] = []
  MIXED_TOKEN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = MIXED_TOKEN.exec(text)) !== null) {
    const raw = match[0]
    if (!hasCjk(raw)) {
      continue
    }
    const parts: string[] = []
    for (const segment of splitCjkSegments(raw)) {
      if (segment.kind === 'other') {
        parts.push(segment.text)
        continue
      }
      const { chars } = segment
      for (let i = 0; i < chars.length - 1; i += 1) {
        parts.push(`${chars[i]!}${chars[i + 1]!}`)
      }
      if (chars.length > 0) {
        parts.push(chars.at(-1)!)
      }
    }
    if (parts.length > 0) {
      tokens.push(parts.join(' '))
    }
  }
  return tokens.join(` ${CJK_TOKEN_SEPARATOR} `)
}

export function combineShadowText(identifiers: string, cjk: string): string {
  if (!cjk) {
    return identifiers
  }
  if (!identifiers) {
    return cjk
  }
  return `${identifiers} ${CJK_TOKEN_SEPARATOR} ${cjk}`
}

/** Convert a CJK-containing query token into exact bigrams, a 1-char prefix, or a boundary-anchored shadow phrase. */
export function cjkQueryParts(token: string): CjkQueryParts {
  const segments = splitCjkSegments(token)
  if (segments.length === 1 && segments[0]!.kind === 'cjk') {
    const { chars } = segments[0]!
    if (chars.length === 1) {
      return { kind: 'prefix', value: chars[0]! }
    }
    if (chars.length === 2) {
      return { kind: 'exact', value: `${chars[0]!}${chars[1]!}` }
    }
    const parts: CjkQueryPart[] = []
    for (let i = 0; i < chars.length - 1; i += 1) {
      parts.push({ text: `${chars[i]!}${chars[i + 1]!}`, prefix: false })
    }
    return { kind: 'shadow-phrase', parts }
  }
  const parts: CjkQueryPart[] = []
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i]!
    if (segment.kind === 'other') {
      parts.push({ text: segment.text, prefix: false })
      continue
    }
    const isLastSegment = i === segments.length - 1
    const { chars } = segment
    if (chars.length === 1) {
      parts.push({ text: chars[0]!, prefix: isLastSegment })
      continue
    }
    for (let j = 0; j < chars.length - 1; j += 1) {
      parts.push({ text: `${chars[j]!}${chars[j + 1]!}`, prefix: false })
    }
    if (!isLastSegment && chars.length > 0) {
      parts.push({ text: chars.at(-1)!, prefix: false })
    }
  }
  if (parts.length === 0) {
    return { kind: 'exact', value: token.normalize('NFC') }
  }
  return { kind: 'shadow-phrase', parts }
}

export function stripCjkTokenSeparator(text: string): string {
  return text.replaceAll(` ${CJK_TOKEN_SEPARATOR} `, ' ').replaceAll(CJK_TOKEN_SEPARATOR, ' ')
}
