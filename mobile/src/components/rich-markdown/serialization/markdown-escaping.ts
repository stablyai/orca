import { createRawMarkdownCodeSpanScanner } from '../../../../../src/shared/markdown/markdown-code-span-runs'

/** The five characters that cannot appear literally in the document's own markup. */
const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'"
}

function decodeEntityToken(entity: string): string | null {
  const lower = entity.toLowerCase()
  if (lower in NAMED_ENTITIES) {
    return NAMED_ENTITIES[lower]!
  }
  if (lower[0] === '#') {
    const isHex = lower[1] === 'x'
    const code = Number.parseInt(lower.slice(isHex ? 2 : 1), isHex ? 16 : 10)
    return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : null
  }
  return null
}

/** The character references the reader decodes. */
export const ENTITY = String.raw`#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos`
const ENTITY_REFERENCE = new RegExp(`&(${ENTITY});`, 'gi')

// Resolve existing entities before re-escaping so &amp; cannot double-encode; range-check numeric code points to avoid throws, leaving unknown entities literal.
export function decodeMarkdownEntities(value: string): string {
  return value.replace(
    ENTITY_REFERENCE,
    (match, entity: string) => decodeEntityToken(entity) ?? match
  )
}

/** Keeps a character reference spelled out in text literal on the next read. */
export function encodeLiteralEntities(value: string): string {
  if (!value.includes('&')) {
    return value
  }
  return value.replace(ENTITY_REFERENCE, '&amp;$1;')
}

export function encodeOutsideCode(
  value: string,
  encode: (plain: string) => string,
  skipUrls = false
): string {
  const codeSpans = createRawMarkdownCodeSpanScanner(value)
  const pattern = skipUrls && /https?:\/\//.test(value) ? /https?:\/\/[^\s<>]*|`+/g : /`+/g
  let encoded = ''
  let plainStart = 0
  for (let m = pattern.exec(value); m; m = pattern.exec(value)) {
    if (m[0].charCodeAt(0) === 104 /* h: https?:// */) {
      continue
    }
    const spanEnd = m.index < plainStart ? null : codeSpans.findSpanEnd(m.index)
    if (spanEnd !== null) {
      encoded += encode(value.slice(plainStart, m.index))
      encoded += value.slice(m.index, spanEnd)
      plainStart = spanEnd
      pattern.lastIndex = spanEnd
    }
  }
  return encoded + encode(value.slice(plainStart))
}

/** Leaves code spans as written because the reader shows their references verbatim. */
export function encodeLiteralEntitiesOutsideCode(value: string): string {
  if (!value.includes('&')) {
    return value
  }
  return value.includes('`')
    ? encodeOutsideCode(value, encodeLiteralEntities)
    : encodeLiteralEntities(value)
}

const numericReference = (char: string) => `&#${char.charCodeAt(0)};`
const encodeReferenceRun = (run: string) => Array.from(run, numericReference).join('')

function hasOddBackslashesBefore(text: string, index: number): boolean {
  let bs = 0
  while (text.charCodeAt(index - 1 - bs) === 92 /* \ */) {
    bs++
  }
  return bs % 2 === 1
}

/**
 * Spells out punctuation in inline text: mode 0 keeps literal entities outside code spans;
 * bit 1 encodes literal emphasis punctuation, bit 2 encodes link-label brackets and backticks,
 * bit 8 marks link labels so backticks inside URLs cannot mask later punctuation from escaping.
 */
export function encodeInlineText(value: string, flags: number): string {
  const mode = flags & 3
  const skipUrls = (flags & 8) !== 0
  if (mode === 0) {
    if (!value.includes('&')) {
      return value
    }
    return value.includes('`')
      ? encodeOutsideCode(value, encodeLiteralEntities, skipUrls)
      : encodeLiteralEntities(value)
  }
  const brackets = (mode & 2) !== 0
  const emphasis = (mode & 1) !== 0
  const pattern = brackets && emphasis ? /[[\]`*_]|~~+/g : brackets ? /[[\]`]/g : /[*_]|~~+/g
  const encode = (plain: string) =>
    encodeLiteralEntities(plain).replace(pattern, encodeReferenceRun)
  return value.includes('`') ? encodeOutsideCode(value, encode, skipUrls) : encode(value)
}

/** An image alt ends at its first unescaped `]`; inside a link label an unescaped `[` breaks it too, and a trailing odd `\` escapes the closing `]`. */
export function encodeImageAltText(value: string, openingToo: boolean): string {
  const encoded = encodeLiteralEntities(value).replace(
    openingToo ? /[[\]]/g : /\]/g,
    (char, offset: number, source: string) =>
      hasOddBackslashesBefore(source, offset) ? char : numericReference(char)
  )
  return hasOddBackslashesBefore(encoded, encoded.length) ? `${encoded.slice(0, -1)}&#92;` : encoded
}

export function escapeLiteralHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char)
}

export function escapeHtml(value: string): string {
  return escapeLiteralHtml(decodeMarkdownEntities(value))
}

/** An attribute value cannot carry a newline, which would end it in the markup being built. */
export function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/\r\n?|\n/g, ' ')
}

const ENTITY_AT = new RegExp(`&(${ENTITY});`, 'iy')
/** Where the text spelled like a reference the reader decodes, with its `;` right before `end`, starts; -1 when none does. */
export function entityStartBefore(text: string, end: number): number {
  if (text.charCodeAt(end - 1) !== 59 /* ; */) {
    return -1
  }
  let start = end - 2
  for (; start >= 0; start--) {
    const code = text.charCodeAt(start)
    const alphanumeric = (code >= 48 && code <= 57) || ((code | 32) >= 97 && (code | 32) <= 122)
    if (!alphanumeric && code !== 35 /* # */) {
      break
    }
  }
  if (text.charCodeAt(start) !== 38 /* & */) {
    return -1
  }
  ENTITY_AT.lastIndex = start
  return ENTITY_AT.test(text) && ENTITY_AT.lastIndex === end ? start : -1
}

// Streams just enough decoded characters to inspect the URL scheme without decoding full 1.5 MiB URLs.
// Strips ASCII controls everywhere and leading spaces only, so workspace filenames with spaces stay valid.
export function isSafeUrlSlice(text: string, start: number, end: number): boolean {
  let scheme = ''
  for (let i = start; i < end && scheme.length < 11;) {
    let ch = text[i]!
    if (text.charCodeAt(i) === 38 /* & */) {
      ENTITY_AT.lastIndex = i
      const m = ENTITY_AT.exec(text)
      const dec = m && ENTITY_AT.lastIndex <= end ? decodeEntityToken(m[1]!) : null
      if (dec !== null) {
        ch = dec
        i = ENTITY_AT.lastIndex
      } else {
        i++
      }
    } else {
      i++
    }
    const code = ch.charCodeAt(0)
    if (code <= 31 || (!scheme && (code === 32 || (code >= 0xa0 && /\s/.test(ch))))) {
      continue
    }
    scheme += ch
  }
  return !/^javascript:/i.test(scheme)
}

/** The one scheme a link or image in untrusted markdown may not carry. */
export function isSafeUrl(value: string | null | undefined): boolean {
  const str = String(value ?? '')
  return isSafeUrlSlice(str, 0, str.length)
}
