import {
  createTomlLineScanState,
  getTomlTableHeader,
  isTomlStructuralLine,
  parseTomlSingleLineStringValue,
  parseTomlStringValue,
  updateTomlLineScanState
} from './config-toml-line-scan'

/** Root keys precede the first table header, so the scan stops there without parsing the rest. */
export function readCodexTopLevelString(config: string, key: string): string | null {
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
        return parseTomlStringValue(config, lineOffset + valueOffset)?.value ?? null
      }
    }
    state = updateTomlLineScanState(state, line)
    lineOffset += line.length + 1
  }
  return null
}

/** Remove the first root string assignment for `key`, preserving every surrounding byte. */
export function removeCodexTopLevelString(config: string, key: string): string {
  let state = createTomlLineScanState()
  let lineOffset = 0
  while (lineOffset < config.length) {
    const lineEnd = config.indexOf('\n', lineOffset)
    const end = lineEnd === -1 ? config.length : lineEnd
    const line = config.slice(lineOffset, end)
    if (isTomlStructuralLine(state)) {
      if (getTomlTableHeader(line)) {
        return config
      }
      const valueOffset = getTopLevelValueOffset(line, key)
      if (valueOffset !== null) {
        return removeTopLevelStringAssignment(config, lineOffset, lineOffset + valueOffset)
      }
    }
    state = updateTomlLineScanState(state, line)
    if (lineEnd === -1) {
      break
    }
    lineOffset = lineEnd + 1
  }
  return config
}

function removeTopLevelStringAssignment(
  config: string,
  lineStart: number,
  valueOffset: number
): string {
  const parsed = parseTomlStringValue(config, valueOffset)
  if (!parsed) {
    return config
  }
  const nextLine = config.indexOf('\n', parsed.end)
  return config.slice(0, lineStart) + config.slice(nextLine === -1 ? config.length : nextLine + 1)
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
