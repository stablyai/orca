import { codePointWidthAt } from '#shared/text/surrogate-safe-text-slice'

// CJK bigram + boundary-preserving shadow tokenization so unicode61 FTS5 matches substrings across Chinese, Japanese, and Korean.

const CJK_CHAR =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3005\u30FC\uFF70]/u
const CJK_RUN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3005\u30FC\uFF70]+/gu
const MIXED_TOKEN_POINT = /[\p{L}\p{N}\p{M}\p{Co}_./+-]/u
const MIXED_TOKEN = new RegExp(`${MIXED_TOKEN_POINT.source}+`, 'gu')
const HAS_UNICODE61_TOKEN_CHAR = /[\p{L}\p{N}\p{Co}_./+-]/u

// Private-use barrier token indexed by unicode61 so adjacent shadow tokens cannot bridge punctuation/spaces.
export const CJK_TOKEN_SEPARATOR = '\uE002'
// Double the existing barrier only on rows with incomplete Hangul at a hard cut.
export const CJK_SPLIT_HANGUL = CJK_TOKEN_SEPARATOR.repeat(2)

// Persist the exact UTF-16 cuts alongside the existing barrier. Both ! and : are
// separators in our unicode61 configuration, so this adds no terms or ranking weight.
const MAX_COMPOSITION_EDGE = 2
export const CJK_EDGE_SUFFIX_LENGTH = CJK_SPLIT_HANGUL.length + 2 * MAX_COMPOSITION_EDGE + 1
const CUT_SUFFIX = new RegExp(
  `${CJK_SPLIT_HANGUL}(!{0,${MAX_COMPOSITION_EDGE}}):(!{0,${MAX_COMPOSITION_EDGE}})$`,
  'u'
)

/** The bridge owns incomplete syllables. Keep genuine Jamo at the other edge intact. */
export function completeCjkProse(text: string, suffix: string): string {
  const cut = CUT_SUFFIX.exec(suffix)
  return cut ? text.slice(cut[1]!.length, text.length - cut[2]!.length) : text
}

export type CjkSegment = { kind: 'cjk'; chars: string[] } | { kind: 'other'; text: string }

export type CjkQueryPart = { text: string; prefix: boolean }

export type CjkQueryParts =
  | { kind: 'prefix'; value: string }
  | { kind: 'exact'; value: string }
  | { kind: 'shadow-phrase'; parts: CjkQueryPart[] }

export function hasCjk(text: string): boolean {
  return CJK_CHAR.test(text)
}

function codePointStart(text: string, offset: number): number {
  return offset > 0 && codePointWidthAt(text, offset - 1) === 2 ? offset - 1 : offset
}

function isNonCjkShadowPointAt(text: string, offset: number): boolean {
  const codePoint = text.codePointAt(offset)
  if (codePoint === undefined) {
    return false
  }
  const point = String.fromCodePoint(codePoint)
  // NFC attaches the voicing mark to the preceding kana, never to a
  // following identifier. Preserve it when trimming long bridge edges.
  return MIXED_TOKEN_POINT.test(point) && !hasCjk(point) && !cutComposition(text, offset)
}

function cutsNonCjkShadowSegment(text: string, offset: number): boolean {
  return (
    isNonCjkShadowPointAt(text, codePointStart(text, offset - 1)) &&
    isNonCjkShadowPointAt(text, offset)
  )
}

// Folded diacritics remain inside tokens; see sqlite3Fts5UnicodeIsdiacritic in fts5_unicode2.c.
export const FOLDED_DIACRITIC =
  /[\u0300-\u0304\u0306-\u030c\u030f\u0311\u031b\u0323-\u0328\u032d-\u032e\u0330-\u0331]/
const HANGUL_CONTINUATION = /[\u1161-\u1175\u11a8-\u11c2]/u

export function couldMatchSplitHangul(first: string, last: string): boolean {
  const end = last.charCodeAt(last.length - 1)
  // A leading V/T or trailing L, V or LV may be one half of a composed syllable.
  return (
    HANGUL_CONTINUATION.test(first[0] ?? '') ||
    /[\u1100-\u1112\u1161-\u1175]$/u.test(last) ||
    (end >= 0xac00 && end <= 0xd7a3 && (end - 0xac00) % 28 === 0)
  )
}

// NFC can span both sides of a cut: kana + mark, Hangul LV + T, or L + V + T.
function cutComposition(text: string, cut: number): { before: number; after: number } | undefined {
  if (
    cut <= 0 ||
    cut >= text.length ||
    (!/[\u3099\u309a]/u.test(text[cut]!) && !HANGUL_CONTINUATION.test(text[cut]!))
  ) {
    return undefined
  }
  if (cut >= 2 && text.slice(cut - 2, cut + 1).normalize('NFC').length === 1) {
    return { before: 2, after: 1 }
  }
  if (text.slice(cut - 1, cut + 1).normalize('NFC').length === 1) {
    const triple =
      cut + 1 < text.length && text.slice(cut - 1, cut + 2).normalize('NFC').length === 1
    return { before: 1, after: triple ? 2 : 1 }
  }
  return undefined
}

const TAIL_SHIFT = 4
const HEAD_SHIFT = 6
const CLIP_MASK = 3

// Carry edge and offset bits through worker transfers and private spill files. The primary
// text must stay verbatim for existing ASCII queries, snippets and ranking.
export function cjkClippedEdges(text: string, start: number, end: number): number {
  const left = codePointStart(text, start) < start ? start + 1 : start
  const right = codePointStart(text, end)
  const head = left > 0 && left < text.length && cutsNonCjkShadowSegment(text, left)
  const tail = right > 0 && right < text.length && cutsNonCjkShadowSegment(text, right)
  return (
    (head ? 1 : 0) +
    (tail ? 2 : 0) +
    (left !== start ? 4 : 0) +
    (right !== end ? 8 : 0) +
    ((cutComposition(text, end)?.before ?? 0) << TAIL_SHIFT) +
    ((cutComposition(text, start)?.after ?? 0) << HEAD_SHIFT)
  )
}

/** Add only the bridge text whose edges preserve the original non-CJK token boundaries. */
export function cjkChunkBridge(text: string, cut: number, overlap: number): string | undefined {
  let start = codePointStart(text, Math.max(0, cut - overlap))
  let end = codePointStart(text, Math.min(text.length, cut + overlap))
  if (!hasCjk(text.slice(start, end))) {
    return undefined
  }
  while (start < cut && cutsNonCjkShadowSegment(text, start)) {
    start += codePointWidthAt(text, start)
  }
  while (end > cut && cutsNonCjkShadowSegment(text, end)) {
    end = codePointStart(text, end - 1)
  }
  start += cutComposition(text, start)?.after ?? 0
  end -= cutComposition(text, end)?.before ?? 0
  return start < cut && end > cut ? text.slice(start, end) : undefined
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
export function cjkShadowText(text: string, clippedEdges = 0): string {
  if (!hasCjk(text)) {
    return ''
  }
  // The bridge owns split compositions. Keep both primary prose slices verbatim.
  const head = (clippedEdges >> HEAD_SHIFT) & CLIP_MASK
  const tail = (clippedEdges >> TAIL_SHIFT) & CLIP_MASK
  const splitHangul =
    (head > 0 && HANGUL_CONTINUATION.test(text[0]!)) ||
    (tail > 0 && /\p{Script=Hangul}/u.test(text.at(-1)!))
  if (head || tail) {
    text = text.slice(head, text.length - tail)
  }
  // A primary cut may leave a lone surrogate outside the first or last mixed token.
  // SQLite TEXT replaces those surrogates with U+FFFD when spilling.
  const left = clippedEdges & 4 ? 1 : 0
  const right = clippedEdges & 8 ? text.length - 1 : text.length
  const tokens: string[] = []
  MIXED_TOKEN.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = MIXED_TOKEN.exec(text)) !== null) {
    const raw = match[0]
    if (!hasCjk(raw)) {
      continue
    }
    const parts: string[] = []
    const segments = splitCjkSegments(raw)
    for (const segment of segments) {
      if (segment.kind === 'other') {
        if (
          (match.index === left && segment === segments[0] && clippedEdges & 1) ||
          (MIXED_TOKEN.lastIndex === right && segment === segments.at(-1) && clippedEdges & 2)
        ) {
          continue
        }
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
  if (splitHangul) {
    tokens.push(`${CJK_SPLIT_HANGUL}${'!'.repeat(head)}:${'!'.repeat(tail)}`)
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
