import {
  createTomlLineScanState,
  getTomlTableHeader,
  isTomlStructuralLine,
  parseTomlSingleLineStringValue,
  parseTomlStringValue,
  updateTomlLineScanState
} from './config-toml-line-scan'

export type TopLevelTomlStringSetting = {
  value: string
  /** Offset of the line that assigns the key. */
  lineStart: number
  /** Offset just past the closing quote of the value. */
  valueEnd: number
}

/** The first root-table string assignment of `key`; table, profile and inline-table keys do not count. */
export function findTopLevelTomlStringSetting(
  config: string,
  key: string
): TopLevelTomlStringSetting | null {
  let state = createTomlLineScanState()
  let lineOffset = 0
  while (lineOffset <= config.length) {
    const lineEnd = config.indexOf('\n', lineOffset)
    const line = config.slice(lineOffset, lineEnd === -1 ? config.length : lineEnd)
    if (isTomlStructuralLine(state)) {
      if (getTomlTableHeader(line)) {
        return null
      }
      const valueOffset = getKeyValueOffset(line, key)
      if (valueOffset !== null) {
        const parsed = parseTomlStringValue(config, lineOffset + valueOffset)
        return parsed ? { value: parsed.value, lineStart: lineOffset, valueEnd: parsed.end } : null
      }
    }
    state = updateTomlLineScanState(state, line)
    lineOffset += line.length + 1
  }
  return null
}

function getKeyValueOffset(line: string, key: string): number | null {
  let index = 0
  while (line[index] === ' ' || line[index] === '\t') {
    index += 1
  }

  if (line.startsWith(key, index)) {
    index += key.length
  } else {
    const parsedKey = parseTomlSingleLineStringValue(line, index)
    if (parsedKey?.value !== key) {
      return null
    }
    index = parsedKey.end
  }

  while (line[index] === ' ' || line[index] === '\t') {
    index += 1
  }
  return line[index] === '=' ? index + 1 : null
}
