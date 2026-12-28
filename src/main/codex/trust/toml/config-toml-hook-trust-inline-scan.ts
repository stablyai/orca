import {
  getTomlTableHeader,
  parseTomlSingleLineStringValue,
  parseTomlStringValue
} from '../../configuration/toml/config-toml-line-scan'
import {
  parseTomlKeyPath,
  parseTomlTableHeaderPath
} from '../../configuration/toml/config-toml-key-path'
import { normalizeCodexHookTrustLookupKey } from '../identity/codex-trust-identity'

export type HookTrustInlineEntry = {
  kind: 'inline'
  key: string
  parentPrefix: string
  valueStart: number
  valueEnd: number
  statementEnd: number
  eol: string
}

export type HookTrustDottedAssignment = {
  kind: 'dotted'
  key: string
  parentPrefix: string
  entryPrefix: string
  property: string | undefined
  valueStart: number
  valueEnd: number
  statementEnd: number
  eol: string
}

export type HookTrustNonTableEntry = HookTrustInlineEntry | HookTrustDottedAssignment

export type HookTrustNonTableScan = {
  entriesByLookupKey: Map<string, HookTrustNonTableEntry[]>
  hasImplicitHooksStateParent: boolean
}

export type InlineTableField = {
  segments: string[]
  valueStart: number
  valueEnd: number
  commaIndex: number
}

type ExtendedScanState = {
  multilineQuote: '"' | "'" | null
  arrayDepth: number
  braceDepth: number
}

type KeySegmentWithOffsets = { value: string; start: number; end: number }

const INITIAL_SCAN_STATE: ExtendedScanState = { multilineQuote: null, arrayDepth: 0, braceDepth: 0 }

export function findHookTrustNonTableEntries(content: string): HookTrustNonTableScan {
  const entriesByLookupKey = new Map<string, HookTrustNonTableEntry[]>()
  let hasImplicitHooksStateParent = false
  let currentTable: string[] | null = []
  let scanState = INITIAL_SCAN_STATE
  let cursor = 0

  while (cursor < content.length) {
    const newlineIndex = content.indexOf('\n', cursor)
    const lineEnd = newlineIndex === -1 ? content.length : newlineIndex
    const rawLine = content.slice(cursor, lineEnd)
    const hasCr = rawLine.endsWith('\r')
    const lineWithoutCr = hasCr ? rawLine.slice(0, -1) : rawLine
    const stripBom = cursor === 0 && lineWithoutCr.charCodeAt(0) === 0xfeff
    const line = stripBom ? lineWithoutCr.slice(1) : lineWithoutCr
    const lineOffset = stripBom ? cursor + 1 : cursor
    const nextCursor = newlineIndex === -1 ? content.length : newlineIndex + 1

    if (isExtendedStructuralLine(scanState)) {
      const header = getTomlTableHeader(line)
      if (header !== null) {
        const parsed = parseTomlTableHeaderPath(header)
        currentTable = parsed && !parsed.isArray ? parsed.segments : null
        scanState = updateExtendedScanState(scanState, line)
        cursor = nextCursor
        continue
      }

      if (currentTable !== null && currentTable.length <= 2) {
        const keyPath = parseTomlKeyPathWithOffsets(line)
        if (keyPath && line[keyPath.end] === '=') {
          const fullPath = [...currentTable, ...keyPath.segments.map((segment) => segment.value)]
          if (fullPath[0] === 'hooks' && fullPath[1] === 'state') {
            if (currentTable.length < 2) {
              hasImplicitHooksStateParent = true
            }
            const nextLineCursor = recordNonTableEntry(
              content,
              entriesByLookupKey,
              currentTable.length,
              keyPath,
              fullPath,
              lineOffset,
              line,
              hasCr ? '\r\n' : '\n',
              nextCursor
            )
            if (nextLineCursor !== null) {
              cursor = nextLineCursor
              scanState = INITIAL_SCAN_STATE
              continue
            }
          }
        }
      }
    }

    scanState = updateExtendedScanState(scanState, line)
    cursor = nextCursor
  }

  return { entriesByLookupKey, hasImplicitHooksStateParent }
}

export function parseInlineTableFields(inlineTableText: string): InlineTableField[] | null {
  if (!inlineTableText.startsWith('{') || !inlineTableText.endsWith('}')) {
    return null
  }
  const fields: InlineTableField[] = []
  const limit = inlineTableText.length - 1
  let index = 1

  while (index < limit) {
    index = skipWhitespaceAndComments(inlineTableText, index, limit)
    if (index >= limit) {
      break
    }
    const key = parseTomlKeyPath(inlineTableText, index)
    if (!key || key.end >= limit) {
      return null
    }
    index = skipHorizontalWhitespace(inlineTableText, key.end)
    if (inlineTableText[index] !== '=') {
      return null
    }
    const valueStart = skipWhitespaceAndComments(inlineTableText, index + 1, limit)
    const scanned = scanInlineTableValue(inlineTableText, valueStart, limit)
    if (!scanned) {
      return null
    }
    fields.push({
      segments: key.segments,
      valueStart,
      valueEnd: scanned.valueEnd,
      commaIndex: scanned.commaIndex
    })
    index = scanned.nextIndex
  }
  return fields
}

export function getTomlLineSpanAt(
  content: string,
  offset: number
): { lineEndWithoutCr: number; nextCursor: number; eol: string } {
  const newlineIndex = content.indexOf('\n', offset)
  const lineEnd = newlineIndex === -1 ? content.length : newlineIndex
  const hasCr = lineEnd > 0 && content[lineEnd - 1] === '\r'
  return {
    lineEndWithoutCr: hasCr ? lineEnd - 1 : lineEnd,
    nextCursor: newlineIndex === -1 ? content.length : newlineIndex + 1,
    eol: hasCr ? '\r\n' : '\n'
  }
}

function recordNonTableEntry(
  content: string,
  entriesByLookupKey: Map<string, HookTrustNonTableEntry[]>,
  tableDepth: number,
  keyPath: { segments: KeySegmentWithOffsets[]; end: number },
  fullPath: readonly string[],
  lineOffset: number,
  line: string,
  eol: string,
  nextCursor: number
): number | null {
  if (fullPath.length < 3) {
    return null
  }
  const keySegment = keyPath.segments[2 - tableDepth]!
  const entryKey = fullPath[2]!
  const parentPrefix = line.slice(0, keySegment.start)
  const entryPrefix = line.slice(0, keySegment.end)
  const valueOffset = skipHorizontalWhitespace(line, keyPath.end + 1)

  if (fullPath.length === 3 && line[valueOffset] === '{') {
    const braceStart = lineOffset + valueOffset
    const braceEnd = findInlineTableClose(content, braceStart)
    if (braceEnd === -1) {
      return null
    }
    const statementLine = getTomlLineSpanAt(content, braceEnd - 1)
    pushNonTableEntry(entriesByLookupKey, {
      kind: 'inline',
      key: entryKey,
      parentPrefix,
      valueStart: braceStart,
      valueEnd: braceEnd,
      statementEnd: statementLine.lineEndWithoutCr,
      eol: statementLine.eol
    })
    return statementLine.nextCursor > nextCursor ? statementLine.nextCursor : null
  }

  if (fullPath.length >= 4) {
    const valueRange = findDottedValueRange(content, lineOffset, line, valueOffset)
    if (!valueRange) {
      return null
    }
    const statementLine = getTomlLineSpanAt(content, Math.max(valueRange.start, valueRange.end - 1))
    pushNonTableEntry(entriesByLookupKey, {
      kind: 'dotted',
      key: entryKey,
      parentPrefix,
      entryPrefix,
      property: fullPath.length === 4 ? fullPath[3] : undefined,
      valueStart: valueRange.start,
      valueEnd: valueRange.end,
      statementEnd: statementLine.lineEndWithoutCr,
      eol: statementLine.eol || eol
    })
    return statementLine.nextCursor > nextCursor ? statementLine.nextCursor : null
  }

  return null
}

function scanInlineTableValue(
  text: string,
  start: number,
  limit: number
): { valueEnd: number; commaIndex: number; nextIndex: number } | null {
  let index = start
  let lastTokenEnd = start
  let braceDepth = 0
  let bracketDepth = 0

  while (index < limit) {
    const char = text[index]
    if (char === ' ' || char === '\t' || char === '\r' || char === '\n') {
      index += 1
      continue
    }
    if (char === '#') {
      const nl = text.indexOf('\n', index)
      index = nl === -1 || nl >= limit ? limit : nl + 1
      continue
    }
    if (braceDepth === 0 && bracketDepth === 0 && char === ',') {
      return lastTokenEnd > start
        ? { valueEnd: lastTokenEnd, commaIndex: index, nextIndex: index + 1 }
        : null
    }
    const stringEnd = skipTomlStringAt(text, index, limit)
    if (stringEnd !== null) {
      if (stringEnd === -1) {
        return null
      }
      index = stringEnd
      lastTokenEnd = index
      continue
    }
    if (char === '{') {
      braceDepth += 1
    } else if (char === '}') {
      if (braceDepth === 0) {
        return null
      }
      braceDepth -= 1
    } else if (char === '[') {
      bracketDepth += 1
    } else if (char === ']') {
      if (bracketDepth === 0) {
        return null
      }
      bracketDepth -= 1
    }
    index += 1
    lastTokenEnd = index
  }

  return braceDepth === 0 && bracketDepth === 0 && lastTokenEnd > start
    ? { valueEnd: lastTokenEnd, commaIndex: -1, nextIndex: limit }
    : null
}

function findInlineTableClose(content: string, openBraceIndex: number): number {
  let index = openBraceIndex
  let braceDepth = 0
  let bracketDepth = 0

  while (index < content.length) {
    const char = content[index]
    if (char === '#') {
      const nl = content.indexOf('\n', index)
      index = nl === -1 ? content.length : nl + 1
      continue
    }
    const stringEnd = skipTomlStringAt(content, index, content.length)
    if (stringEnd !== null) {
      if (stringEnd === -1) {
        return -1
      }
      index = stringEnd
      continue
    }
    if (char === '{') {
      braceDepth += 1
    } else if (char === '}') {
      braceDepth -= 1
      if (braceDepth === 0 && bracketDepth === 0) {
        return index + 1
      }
      if (braceDepth < 0) {
        return -1
      }
    } else if (char === '[') {
      bracketDepth += 1
    } else if (char === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1)
    }
    index += 1
  }
  return -1
}

function skipTomlStringAt(text: string, index: number, limit: number): number | null {
  if (text.startsWith('"""', index) || text.startsWith("'''", index)) {
    const parsed = parseTomlStringValue(text, index)
    return parsed && parsed.end <= limit ? parsed.end : -1
  }
  if (text[index] === '"' || text[index] === "'") {
    const parsed = parseTomlSingleLineStringValue(text, index)
    return parsed && parsed.end <= limit ? parsed.end : -1
  }
  return null
}

function findDottedValueRange(
  content: string,
  lineOffset: number,
  line: string,
  valueOffsetInLine: number
): { start: number; end: number } | null {
  if (valueOffsetInLine >= line.length) {
    return null
  }
  const start = lineOffset + valueOffsetInLine
  if (line.startsWith('"""', valueOffsetInLine) || line.startsWith("'''", valueOffsetInLine)) {
    const parsed = parseTomlStringValue(content, start)
    return parsed ? { start: parsed.start, end: parsed.end } : null
  }
  if (line[valueOffsetInLine] === '"' || line[valueOffsetInLine] === "'") {
    const parsed = parseTomlSingleLineStringValue(line, valueOffsetInLine)
    return parsed ? { start: lineOffset + parsed.start, end: lineOffset + parsed.end } : null
  }
  if (line[valueOffsetInLine] === '{') {
    const end = findInlineTableClose(content, start)
    return end === -1 ? null : { start, end }
  }
  let lastNonWs = valueOffsetInLine
  for (let i = valueOffsetInLine; i < line.length && line[i] !== '#'; i += 1) {
    if (line[i] !== ' ' && line[i] !== '\t') {
      lastNonWs = i + 1
    }
  }
  return lastNonWs > valueOffsetInLine ? { start, end: lineOffset + lastNonWs } : null
}

function parseTomlKeyPathWithOffsets(
  source: string,
  offset = 0
): { segments: KeySegmentWithOffsets[]; end: number } | null {
  const segments: KeySegmentWithOffsets[] = []
  let index = skipHorizontalWhitespace(source, offset)
  while (index < source.length) {
    const quoted = parseTomlSingleLineStringValue(source, index)
    if (quoted) {
      segments.push({ value: quoted.value, start: quoted.start, end: quoted.end })
      index = quoted.end
    } else {
      const bare = /^[A-Za-z0-9_-]+/.exec(source.slice(index))
      if (!bare) {
        return null
      }
      segments.push({ value: bare[0], start: index, end: index + bare[0].length })
      index += bare[0].length
    }
    index = skipHorizontalWhitespace(source, index)
    if (source[index] !== '.') {
      return { segments, end: index }
    }
    index = skipHorizontalWhitespace(source, index + 1)
  }
  return null
}

function isExtendedStructuralLine(state: ExtendedScanState): boolean {
  return state.multilineQuote === null && state.arrayDepth === 0 && state.braceDepth === 0
}

function updateExtendedScanState(state: ExtendedScanState, line: string): ExtendedScanState {
  let { multilineQuote, arrayDepth, braceDepth } = state
  for (let index = 0; index < line.length;) {
    if (multilineQuote !== null) {
      if (multilineQuote === '"' && line[index] === '\\') {
        index += 2
        continue
      }
      let run = 0
      while (run < 5 && line[index + run] === multilineQuote) {
        run += 1
      }
      if (run >= 3) {
        multilineQuote = null
        index += run
      } else {
        index += 1
      }
      continue
    }
    const char = line[index]
    if (char === '#') {
      break
    }
    if (line.startsWith('"""', index) || line.startsWith("'''", index)) {
      multilineQuote = char === '"' ? '"' : "'"
      index += 3
      continue
    }
    if (char === '"' || char === "'") {
      const parsed = parseTomlSingleLineStringValue(line, index)
      index = parsed ? parsed.end : line.length
      continue
    }
    if (char === '[') {
      arrayDepth += 1
    } else if (char === ']') {
      arrayDepth = Math.max(0, arrayDepth - 1)
    } else if (char === '{') {
      braceDepth += 1
    } else if (char === '}') {
      braceDepth = Math.max(0, braceDepth - 1)
    }
    index += 1
  }
  return { multilineQuote, arrayDepth, braceDepth }
}

function skipHorizontalWhitespace(source: string, offset: number): number {
  let index = offset
  while (source[index] === ' ' || source[index] === '\t') {
    index += 1
  }
  return index
}

function skipWhitespaceAndComments(source: string, offset: number, limit: number): number {
  let index = offset
  while (index < limit) {
    const char = source[index]
    if (char === ' ' || char === '\t' || char === '\r' || char === '\n') {
      index += 1
      continue
    }
    if (char === '#') {
      const nl = source.indexOf('\n', index)
      index = nl === -1 || nl >= limit ? limit : nl + 1
      continue
    }
    break
  }
  return index
}

function pushNonTableEntry(
  map: Map<string, HookTrustNonTableEntry[]>,
  entry: HookTrustNonTableEntry
): void {
  const lookupKey = normalizeCodexHookTrustLookupKey(entry.key)
  const existing = map.get(lookupKey)
  if (existing) {
    existing.push(entry)
  } else {
    map.set(lookupKey, [entry])
  }
}
