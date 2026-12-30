type PatternCursor = { pattern: number; text: number }

const ASTERISK = 0x2a
const QUESTION_MARK = 0x3f
const BACKSLASH = 0x5c

/** UTF-16 units of the code point at `index`; Chromium's CBU16_NEXT steps over a pair as one. */
function codePointLength(text: string, index: number): number {
  return (text.codePointAt(index) ?? 0) > 0xffff ? 2 : 1
}

/** Chromium's SearchForChars: finds the next segment within `distance` (-1: any) characters. */
function searchSegment(
  pattern: string,
  text: string,
  cursor: PatternCursor,
  distance: number
): boolean {
  const patternStart = cursor.pattern
  let textStart = cursor.text
  let escape = false
  while (true) {
    if (cursor.pattern === pattern.length) {
      if (cursor.text === text.length) {
        return true
      }
    } else {
      const char = pattern.codePointAt(cursor.pattern)
      if (!escape && (char === ASTERISK || char === QUESTION_MARK)) {
        return true
      }
      if (!escape && char === BACKSLASH) {
        escape = true
        cursor.pattern++
        continue
      }
      escape = false
      if (cursor.text === text.length) {
        return false
      }
      if (char === text.codePointAt(cursor.text)) {
        const length = codePointLength(pattern, cursor.pattern)
        cursor.pattern += length
        cursor.text += length
        continue
      }
    }
    if (distance === 0) {
      return false
    }
    distance--
    cursor.pattern = patternStart
    textStart += codePointLength(text, textStart)
    cursor.text = textStart
    escape = false
  }
}

/**
 * Chromium's base::MatchPattern: `*` matches any run of characters, `?` zero or one, `\` escapes
 * the next. Ported rather than compiled to a RegExp, which backtracks catastrophically on patterns
 * like `*a*a*a*a*b`.
 */
export function matchesChromiumPattern(text: string, pattern: string): boolean {
  const cursor: PatternCursor = { pattern: 0, text: 0 }
  do {
    let distance = 0
    for (; cursor.pattern < pattern.length; cursor.pattern++) {
      const char = pattern.codePointAt(cursor.pattern)
      if (char === ASTERISK) {
        distance = -1
      } else if (char === QUESTION_MARK) {
        distance = distance < 0 ? -1 : distance + 1
      } else {
        break
      }
    }
    if (!searchSegment(pattern, text, cursor, distance)) {
      return false
    }
  } while (cursor.pattern < pattern.length)
  return true
}
