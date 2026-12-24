const QUOTE = 0x22
const BACKSLASH = 0x5c
const COLON = 0x3a
const COMMA = 0x2c
const OPEN_BRACE = 0x7b
const CLOSE_BRACE = 0x7d
const OPEN_BRACKET = 0x5b
const CLOSE_BRACKET = 0x5d

export function isJsonWhitespaceCode(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d
}

export function skipJsonWhitespace(line: string, index: number): number {
  for (;;) {
    if (!isJsonWhitespaceCode(line.charCodeAt(index))) {
      return index
    }
    index++
  }
}

export function onlyJsonWhitespaceFrom(line: string, index: number): boolean {
  return skipJsonWhitespace(line, index) >= line.length
}

function isDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39
}

function isHexDigit(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x46) ||
    (code >= 0x61 && code <= 0x66)
  )
}

/** Index just past the closing quote of a valid RFC 8259 string at `start`, or -1 when invalid. */
export function validateJsonStringEnd(line: string, start: number): number {
  const len = line.length
  if (line.charCodeAt(start) !== QUOTE) {
    return -1
  }
  let index = start + 1
  while (index < len) {
    const code = line.charCodeAt(index)
    if (code === QUOTE) {
      return index + 1
    }
    if (code < 0x20) {
      return -1
    }
    if (code === BACKSLASH) {
      index++
      if (index >= len) {
        return -1
      }
      const esc = line.charCodeAt(index)
      if (esc === 0x75) {
        if (
          index + 4 >= len ||
          !isHexDigit(line.charCodeAt(index + 1)) ||
          !isHexDigit(line.charCodeAt(index + 2)) ||
          !isHexDigit(line.charCodeAt(index + 3)) ||
          !isHexDigit(line.charCodeAt(index + 4))
        ) {
          return -1
        }
        index += 4
      } else if (
        esc !== QUOTE &&
        esc !== BACKSLASH &&
        esc !== 0x2f &&
        esc !== 0x62 &&
        esc !== 0x66 &&
        esc !== 0x6e &&
        esc !== 0x72 &&
        esc !== 0x74
      ) {
        return -1
      }
    }
    index++
  }
  return -1
}

function validateJsonNumberEnd(line: string, start: number): number {
  const len = line.length
  let index = start
  if (line.charCodeAt(index) === 0x2d) {
    index++
  }
  if (index >= len) {
    return -1
  }
  const first = line.charCodeAt(index)
  if (first === 0x30) {
    index++
  } else if (first >= 0x31 && first <= 0x39) {
    index++
    while (index < len && isDigit(line.charCodeAt(index))) {
      index++
    }
  } else {
    return -1
  }
  if (index < len && line.charCodeAt(index) === 0x2e) {
    index++
    if (index >= len || !isDigit(line.charCodeAt(index))) {
      return -1
    }
    index++
    while (index < len && isDigit(line.charCodeAt(index))) {
      index++
    }
  }
  if (index < len) {
    const exp = line.charCodeAt(index)
    if (exp === 0x65 || exp === 0x45) {
      index++
      if (index < len) {
        const sign = line.charCodeAt(index)
        if (sign === 0x2b || sign === 0x2d) {
          index++
        }
      }
      if (index >= len || !isDigit(line.charCodeAt(index))) {
        return -1
      }
      index++
      while (index < len && isDigit(line.charCodeAt(index))) {
        index++
      }
    }
  }
  return index
}

/** Index just past a valid RFC 8259 value at `start`, or -1 when invalid. Zero object allocations. */
export function validateJsonValueEnd(line: string, start: number): number {
  // Stack entries track container kind: true for object, false for array.
  const stack: boolean[] = []
  let index = start
  for (;;) {
    const code = line.charCodeAt(index)
    if (code === QUOTE) {
      index = validateJsonStringEnd(line, index)
      if (index === -1) {
        return -1
      }
    } else if (code === OPEN_BRACE) {
      index = skipJsonWhitespace(line, index + 1)
      if (line.charCodeAt(index) === CLOSE_BRACE) {
        index++
      } else {
        if (line.charCodeAt(index) !== QUOTE) {
          return -1
        }
        index = validateJsonStringEnd(line, index)
        if (index === -1) {
          return -1
        }
        index = skipJsonWhitespace(line, index)
        if (line.charCodeAt(index) !== COLON) {
          return -1
        }
        stack.push(true)
        index = skipJsonWhitespace(line, index + 1)
        continue
      }
    } else if (code === OPEN_BRACKET) {
      index = skipJsonWhitespace(line, index + 1)
      if (line.charCodeAt(index) === CLOSE_BRACKET) {
        index++
      } else {
        stack.push(false)
        continue
      }
    } else if (code === 0x74) {
      if (!line.startsWith('true', index)) {
        return -1
      }
      index += 4
    } else if (code === 0x66) {
      if (!line.startsWith('false', index)) {
        return -1
      }
      index += 5
    } else if (code === 0x6e) {
      if (!line.startsWith('null', index)) {
        return -1
      }
      index += 4
    } else {
      index = validateJsonNumberEnd(line, index)
      if (index === -1) {
        return -1
      }
    }

    for (;;) {
      if (stack.length === 0) {
        return index
      }
      index = skipJsonWhitespace(line, index)
      const sep = line.charCodeAt(index)
      if (stack.at(-1)) {
        if (sep === CLOSE_BRACE) {
          stack.pop()
          index++
          continue
        }
        if (sep !== COMMA) {
          return -1
        }
        index = skipJsonWhitespace(line, index + 1)
        if (line.charCodeAt(index) !== QUOTE) {
          return -1
        }
        index = validateJsonStringEnd(line, index)
        if (index === -1) {
          return -1
        }
        index = skipJsonWhitespace(line, index)
        if (line.charCodeAt(index) !== COLON) {
          return -1
        }
        index = skipJsonWhitespace(line, index + 1)
        break
      }
      if (sep === CLOSE_BRACKET) {
        stack.pop()
        index++
        continue
      }
      if (sep !== COMMA) {
        return -1
      }
      index = skipJsonWhitespace(line, index + 1)
      break
    }
  }
}
