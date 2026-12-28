import { splitByteOrderMark } from '#shared/text/byte-order-mark'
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
  const { text } = splitByteOrderMark(config)
  let state = createTomlLineScanState()
  let lineOffset = 0
  while (lineOffset <= text.length) {
    const lineEnd = text.indexOf('\n', lineOffset)
    const line = text.slice(lineOffset, lineEnd === -1 ? text.length : lineEnd)
    if (isTomlStructuralLine(state)) {
      if (getTomlTableHeader(line)) {
        return null
      }
      const valueOffset = getTopLevelValueOffset(line, key)
      if (valueOffset !== null) {
        return parseTomlStringValue(text, lineOffset + valueOffset)?.value ?? null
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
