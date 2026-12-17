import {
  createTomlLineScanState,
  getTomlTableHeader,
  isTomlStructuralLine,
  parseTomlSingleLineStringValue,
  parseTomlStringValue,
  type ParsedTomlString,
  updateTomlLineScanState
} from './config-toml-line-scan'

/** Root keys precede the first table header, so the scan stops there without parsing the rest. */
export function readCodexTopLevelString(config: string, key: string): string | null {
  return findCodexTopLevelString(config, key)?.value ?? null
}

export function findCodexTopLevelString(config: string, key: string): ParsedTomlString | null {
  let state = createTomlLineScanState()
  let lineOffset = 0
  while (lineOffset <= config.length) {
    const lineEnd = config.indexOf('\n', lineOffset)
    const line = config.slice(lineOffset, lineEnd === -1 ? config.length : lineEnd)
    if (isTomlStructuralLine(state)) {
      if (getTomlTableHeader(line)) {
        return null
      }
      const valueOffset = getTopLevelValueOffset(line, key)
      if (valueOffset !== null) {
        return parseTomlStringValue(config, lineOffset + valueOffset)
      }
    }
    state = updateTomlLineScanState(state, line)
    lineOffset += line.length + 1
  }
  return null
}

function getTopLevelValueOffset(line: string, key: string): number | null {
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
