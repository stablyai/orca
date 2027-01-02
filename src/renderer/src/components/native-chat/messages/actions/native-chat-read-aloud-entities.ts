/** Decodes HTML character references in Read Aloud speech text. */

/** Common named HTML character references that show up in chat Markdown. */
const NAMED_REFERENCES = new Map<string, string>([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
  ['mdash', '\u2014'],
  ['ndash', '\u2013'],
  ['hellip', '\u2026'],
  ['lsquo', '\u2018'],
  ['rsquo', '\u2019'],
  ['ldquo', '\u201C'],
  ['rdquo', '\u201D'],
  ['laquo', '\u00AB'],
  ['raquo', '\u00BB'],
  ['copy', '\u00A9'],
  ['reg', '\u00AE'],
  ['trade', '\u2122'],
  ['times', '\u00D7'],
  ['divide', '\u00F7'],
  ['deg', '\u00B0'],
  ['plusmn', '\u00B1'],
  ['middot', '\u00B7'],
  ['bull', '\u2022'],
  ['euro', '\u20AC'],
  ['pound', '\u00A3'],
  ['yen', '\u00A5'],
  ['cent', '\u00A2'],
  ['sect', '\u00A7'],
  ['para', '\u00B6']
])

/** Decode the character reference starting at `&` (`amp`), or null when it is not a valid one. */
function decodeReferenceAt(text: string, amp: number): { value: string; end: number } | null {
  let index = amp + 1
  const limit = Math.min(text.length, amp + 34)
  while (index < limit && text[index] !== ';') {
    const char = text[index]
    if (!/[0-9A-Za-z#]/.test(char)) {
      return null
    }
    index += 1
  }
  if (text[index] !== ';') {
    return null
  }
  const body = text.slice(amp + 1, index)
  if (body.startsWith('#')) {
    const hex = body[1] === 'x' || body[1] === 'X'
    const digits = hex ? body.slice(2) : body.slice(1)
    if (digits.length === 0 || digits.length > 7) {
      return null
    }
    if (hex ? !/^[0-9a-fA-F]+$/.test(digits) : !/^[0-9]+$/.test(digits)) {
      return null
    }
    const codePoint = hex ? Number.parseInt(digits, 16) : Number.parseInt(digits, 10)
    if (
      codePoint <= 0 ||
      codePoint > 0x10ffff ||
      (codePoint >= 0xd800 && codePoint <= 0xdfff) ||
      // 占位符定界符只能由本文件写入，解码不能造出来。
      codePoint === 0xe000 ||
      codePoint === 0xe001
    ) {
      return null
    }
    return { value: String.fromCodePoint(codePoint), end: index + 1 }
  }
  const named = NAMED_REFERENCES.get(body)
  return named === undefined ? null : { value: named, end: index + 1 }
}

/** Decode HTML character references (`&amp;`, `&#xC548;`) in prose; unknown ones stay literal. */
export function decodeCharacterReferences(text: string): string {
  if (!text.includes('&')) {
    return text
  }
  let result = ''
  let index = 0
  while (index < text.length) {
    const amp = text.indexOf('&', index)
    if (amp === -1) {
      return result + text.slice(index)
    }
    result += text.slice(index, amp)
    const decoded = decodeReferenceAt(text, amp)
    if (decoded === null) {
      result += '&'
      index = amp + 1
    } else {
      result += decoded.value
      index = decoded.end
    }
  }
  return result
}
