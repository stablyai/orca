// Scan structure without reserializing so TOML edits preserve surrounding bytes.

export type TomlLineScanState = {
  basic: boolean
  literal: boolean
  arrayDepth: number
  inlineTableDepth: number
}

export type ParsedTomlString = {
  value: string
  start: number
  end: number
}

type TomlMultilineMode = 'basic' | 'literal' | null

export function createTomlLineScanState(): TomlLineScanState {
  return { basic: false, literal: false, arrayDepth: 0, inlineTableDepth: 0 }
}

// Multiline values can contain text resembling headers and assignments.
export function isTomlStructuralLine(state: TomlLineScanState): boolean {
  return !state.basic && !state.literal && state.arrayDepth === 0 && state.inlineTableDepth === 0
}

export function updateTomlLineScanState(state: TomlLineScanState, line: string): TomlLineScanState {
  let mode: TomlMultilineMode = state.basic ? 'basic' : state.literal ? 'literal' : null
  let { arrayDepth, inlineTableDepth } = state
  let index = 0
  while (index < line.length) {
    if (mode === 'basic') {
      if (line[index] === '\\') {
        index += 2
        continue
      }
      const closing = getTomlMultilineCloserLength(line, index, '"')
      if (closing !== null) {
        mode = null
        index += closing
        continue
      }
      index += 1
      continue
    }
    if (mode === 'literal') {
      const closing = getTomlMultilineCloserLength(line, index, "'")
      if (closing !== null) {
        mode = null
        index += closing
        continue
      }
      index += 1
      continue
    }

    const char = line[index]
    if (char === '#') {
      break
    }
    if (line.startsWith('"""', index)) {
      mode = 'basic'
      index += 3
      continue
    }
    if (line.startsWith("'''", index)) {
      mode = 'literal'
      index += 3
      continue
    }
    if (char === '"') {
      index = skipTomlBasicString(line, index + 1)
      continue
    }
    if (char === "'") {
      index = skipTomlLiteralString(line, index + 1)
      continue
    }
    // Arrays already protect their contents, including any inline tables nested inside them.
    if (char === '[') {
      arrayDepth += 1
    } else if (char === ']') {
      arrayDepth = Math.max(0, arrayDepth - 1)
    } else if (arrayDepth === 0 && char === '{') {
      inlineTableDepth += 1
    } else if (arrayDepth === 0 && char === '}') {
      inlineTableDepth = Math.max(0, inlineTableDepth - 1)
    }
    index += 1
  }
  return { basic: mode === 'basic', literal: mode === 'literal', arrayDepth, inlineTableDepth }
}

export function getTomlTableHeader(line: string): string | null {
  let index = 0
  while (index < line.length && line[index] !== '#') {
    if (line[index] === '"') {
      index = skipTomlBasicString(line, index + 1)
    } else if (line[index] === "'") {
      index = skipTomlLiteralString(line, index + 1)
    } else {
      index++
    }
  }
  const header = line.slice(0, index).trimEnd()
  return /^\s*\[\[?[^\r\n]+\]\]?$/.test(header) ? header : null
}

export function parseTomlSingleLineStringValue(
  line: string,
  offset: number
): ParsedTomlString | null {
  let index = offset
  while (line[index] === ' ' || line[index] === '\t') {
    index += 1
  }

  if (line.startsWith('"""', index) || line.startsWith("'''", index)) {
    return null
  }

  const quote = line[index]
  if (quote !== '"' && quote !== "'") {
    return null
  }

  const start = index
  index += 1
  let value = ''
  while (index < line.length) {
    const char = line[index]
    if (char === '\n' || char === '\r') {
      return null
    }
    if (char === quote) {
      return { value, start, end: index + 1 }
    }
    if (quote === '"' && char === '\\') {
      const escaped = parseTomlBasicStringEscape(line, index)
      if (!escaped) {
        return null
      }
      value += escaped.value
      index = escaped.nextIndex
      continue
    }
    value += char
    index += 1
  }
  return null
}

// Codex accepts multiline string settings, so classifiers must inspect them too.
export function parseTomlStringValue(source: string, offset: number): ParsedTomlString | null {
  let index = offset
  while (source[index] === ' ' || source[index] === '\t') {
    index += 1
  }

  const delimiter = source.startsWith('"""', index)
    ? '"""'
    : source.startsWith("'''", index)
      ? "'''"
      : null
  if (!delimiter) {
    return parseTomlSingleLineStringValue(source, offset)
  }

  const start = index
  index += delimiter.length
  index = skipInitialTomlMultilineNewline(source, index)
  let value = ''
  while (index < source.length) {
    if (source.startsWith(delimiter, index)) {
      return { value, start, end: index + delimiter.length }
    }

    if (delimiter === '"""' && source[index] === '\\') {
      const continuationEnd = getTomlMultilineContinuationEnd(source, index)
      if (continuationEnd !== null) {
        index = continuationEnd
        continue
      }
      const escaped = parseTomlBasicStringEscape(source, index)
      if (!escaped) {
        return null
      }
      value += escaped.value
      index = escaped.nextIndex
      continue
    }

    if (source[index] === '\r') {
      value += '\n'
      index += source[index + 1] === '\n' ? 2 : 1
      continue
    }
    value += source[index]
    index += 1
  }
  return null
}

// Up to two content quotes may sit against the closer, so a run of 3-5 quotes ends the string.
export function getTomlMultilineCloserLength(
  line: string,
  index: number,
  quote: '"' | "'"
): number | null {
  let run = 0
  while (line[index + run] === quote) {
    run += 1
  }
  return run < 3 ? null : Math.min(run, 5)
}

export function skipTomlBasicString(line: string, startIndex: number): number {
  let index = startIndex
  while (index < line.length) {
    const char = line[index]
    if (char === '\\') {
      index += 2
      continue
    }
    if (char === '"') {
      return index + 1
    }
    index += 1
  }
  return index
}

export function skipTomlLiteralString(line: string, startIndex: number): number {
  const endIndex = line.indexOf("'", startIndex)
  return endIndex === -1 ? line.length : endIndex + 1
}

function skipInitialTomlMultilineNewline(source: string, index: number): number {
  if (source[index] === '\r' && source[index + 1] === '\n') {
    return index + 2
  }
  return source[index] === '\n' ? index + 1 : index
}

function getTomlMultilineContinuationEnd(source: string, slashIndex: number): number | null {
  let index = slashIndex + 1
  while (source[index] === ' ' || source[index] === '\t') {
    index += 1
  }
  if (source[index] === '\r' && source[index + 1] === '\n') {
    index += 2
  } else if (source[index] === '\n') {
    index += 1
  } else {
    return null
  }

  while (
    source[index] === ' ' ||
    source[index] === '\t' ||
    source[index] === '\n' ||
    source[index] === '\r'
  ) {
    index += 1
  }
  return index
}

function parseTomlBasicStringEscape(
  line: string,
  slashIndex: number
): { value: string; nextIndex: number } | null {
  const escaped = line[slashIndex + 1]
  switch (escaped) {
    case 'b':
      return { value: '\b', nextIndex: slashIndex + 2 }
    case 't':
      return { value: '\t', nextIndex: slashIndex + 2 }
    case 'n':
      return { value: '\n', nextIndex: slashIndex + 2 }
    case 'f':
      return { value: '\f', nextIndex: slashIndex + 2 }
    case 'r':
      return { value: '\r', nextIndex: slashIndex + 2 }
    case '"':
    case '\\':
      return { value: escaped, nextIndex: slashIndex + 2 }
    case 'x':
      return parseTomlUnicodeEscape(line, slashIndex + 2, 2)
    case 'u':
      return parseTomlUnicodeEscape(line, slashIndex + 2, 4)
    case 'U':
      return parseTomlUnicodeEscape(line, slashIndex + 2, 8)
    default:
      return null
  }
}

function parseTomlUnicodeEscape(
  line: string,
  start: number,
  length: number
): { value: string; nextIndex: number } | null {
  const raw = line.slice(start, start + length)
  if (!new RegExp(`^[0-9a-fA-F]{${length}}$`).test(raw)) {
    return null
  }
  const codePoint = Number.parseInt(raw, 16)
  // String.fromCodePoint accepts lone surrogates, but TOML requires Unicode scalar values.
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
    return null
  }
  try {
    return { value: String.fromCodePoint(codePoint), nextIndex: start + length }
  } catch {
    return null
  }
}

export function withTrailingCr(originalLine: string, rendered: string): string {
  return originalLine.endsWith('\r') ? `${rendered}\r` : rendered
}

export function withCrLine(rendered: string, usesCrlf: boolean): string {
  return usesCrlf ? `${rendered}\r` : rendered
}

export function joinPreservingTrailingNewline(lines: string[], usesCrlf: boolean): string {
  const result = lines.join('\n')
  if (result.endsWith('\n') || result.length === 0) {
    return result
  }
  return result.endsWith('\r') ? `${result}\n` : `${result}${usesCrlf ? '\r\n' : '\n'}`
}
