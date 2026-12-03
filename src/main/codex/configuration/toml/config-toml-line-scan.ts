// Scan structure without reserializing so TOML edits preserve surrounding bytes.

export type TomlLineScanState = {
  basic: boolean
  literal: boolean
  arrayDepth: number
}

export type ParsedTomlString = {
  value: string
  start: number
  end: number
}

type TomlMultilineMode = 'basic' | 'literal' | null

export function createTomlLineScanState(): TomlLineScanState {
  return { basic: false, literal: false, arrayDepth: 0 }
}

// Multiline values can contain text resembling headers and assignments.
export function isTomlStructuralLine(state: TomlLineScanState): boolean {
  return !state.basic && !state.literal && state.arrayDepth === 0
}

export function updateTomlLineScanState(
  state: TomlLineScanState,
  source: string,
  start = 0,
  end = source.length
): TomlLineScanState {
  let mode: TomlMultilineMode = state.basic ? 'basic' : state.literal ? 'literal' : null
  let arrayDepth = state.arrayDepth
  let index = start
  while (index < end) {
    if (mode !== null) {
      if (mode === 'basic' && source.charCodeAt(index) === 92) {
        index += 2
        continue
      }
      const closing = getTomlMultilineCloserLength(source, index, end, mode === 'basic' ? 34 : 39)
      if (closing !== null) {
        mode = null
        index += closing
      } else {
        index += 1
      }
      continue
    }

    const code = source.charCodeAt(index)
    if (code === 35) {
      break
    }
    if (code === 34 || code === 39) {
      const triple =
        index + 2 < end &&
        source.charCodeAt(index + 1) === code &&
        source.charCodeAt(index + 2) === code
      if (triple) {
        mode = code === 34 ? 'basic' : 'literal'
        index += 3
      } else {
        index =
          code === 34
            ? skipTomlBasicString(source, index + 1, end)
            : skipTomlLiteralString(source, index + 1, end)
      }
      continue
    }
    // Header brackets balance on one line; remaining depth belongs to a multiline array.
    if (code === 91) {
      arrayDepth += 1
    } else if (code === 93 && arrayDepth > 0) {
      arrayDepth -= 1
    }
    index += 1
  }
  const basic = mode === 'basic'
  const literal = mode === 'literal'
  return basic === state.basic && literal === state.literal && arrayDepth === state.arrayDepth
    ? state
    : { basic, literal, arrayDepth }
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
  return /^\s*\[\[?.+\]\]?$/.test(header) ? header : null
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
function getTomlMultilineCloserLength(
  source: string,
  index: number,
  end: number,
  quoteCode: number
): number | null {
  let run = 0
  while (index + run < end && source.charCodeAt(index + run) === quoteCode) {
    run += 1
  }
  return run < 3 ? null : Math.min(run, 5)
}

function skipTomlBasicString(source: string, startIndex: number, end = source.length): number {
  let index = startIndex
  while (index < end) {
    const code = source.charCodeAt(index)
    if (code === 92) {
      index += 2
      continue
    }
    if (code === 34) {
      return index + 1
    }
    index += 1
  }
  return end
}

function skipTomlLiteralString(source: string, startIndex: number, end = source.length): number {
  const endIndex = source.indexOf("'", startIndex)
  return endIndex === -1 || endIndex >= end ? end : endIndex + 1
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
