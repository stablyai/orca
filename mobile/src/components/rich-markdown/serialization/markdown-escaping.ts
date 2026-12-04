/** The five characters that cannot appear literally in the document's own markup. */
const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}

function decodeEntityToken(entity: string): string | null {
  const lower = entity.toLowerCase()
  if (lower === 'amp') {
    return '&'
  }
  if (lower === 'lt') {
    return '<'
  }
  if (lower === 'gt') {
    return '>'
  }
  if (lower === 'quot') {
    return '"'
  }
  if (lower === 'apos') {
    return "'"
  }
  if (lower.startsWith('#x')) {
    const hex = Number.parseInt(lower.slice(2), 16)
    return Number.isFinite(hex) && hex >= 0 && hex <= 0x10ffff ? String.fromCodePoint(hex) : null
  }
  if (lower.startsWith('#')) {
    const code = Number.parseInt(lower.slice(1), 10)
    return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : null
  }
  return null
}

// Resolve existing entities before re-escaping so &amp; cannot double-encode; range-check numeric code points to avoid throws, leaving unknown entities literal.
export function decodeMarkdownEntities(value: string): string {
  return value.replace(
    /&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi,
    (match, entity: string) => decodeEntityToken(entity) ?? match
  )
}

export function escapeLiteralHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char)
}

export function escapeHtml(value: string): string {
  return escapeLiteralHtml(decodeMarkdownEntities(value))
}

/** An attribute value cannot carry a newline, which would end it in the markup being built. */
export function escapeAttr(value: string): string {
  return escapeHtml(value).replace(/\n/g, ' ')
}

const ENTITY_AT = /&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/iy

// Streams just enough decoded characters to inspect the URL scheme without decoding full 1.5 MiB URLs.
// Strips ASCII controls everywhere and leading spaces only, so workspace filenames with spaces stay valid.
export function isSafeUrlSlice(text: string, start: number, end: number): boolean {
  let scheme = ''
  let i = start
  while (i < end && scheme.length < 11) {
    let ch: string
    if (text.charCodeAt(i) === 38 /* & */) {
      ENTITY_AT.lastIndex = i
      const m = ENTITY_AT.exec(text)
      if (m && ENTITY_AT.lastIndex <= end) {
        const decoded = decodeEntityToken(m[1]!)
        if (decoded !== null) {
          ch = decoded
          i = ENTITY_AT.lastIndex
        } else {
          ch = '&'
          i++
        }
      } else {
        ch = '&'
        i++
      }
    } else {
      ch = text[i]!
      i++
    }
    const code = ch.charCodeAt(0)
    if (code <= 31 || (scheme.length === 0 && (code === 32 || (code >= 0xa0 && /\s/.test(ch))))) {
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
