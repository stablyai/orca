import { parseTomlKeyPath } from '../../configuration/toml/config-toml-key-path'
import {
  createTomlLineScanState,
  isTomlStructuralLine,
  parseTomlStringValue,
  updateTomlLineScanState
} from '../../configuration/toml/config-toml-line-scan'

export type ProjectTrustLevelEntry = {
  /** Null when the value is not a recognised trust level; the key still exists. */
  value: 'trusted' | 'untrusted' | null
  /** Offsets of the assignment's lines within the scanned text, excluding any trailing `\r`. */
  start: number
  end: number
  line: string
}

// Codex also writes quoted trust_level keys.
export function findProjectTrustLevelEntries(text: string): ProjectTrustLevelEntry[] {
  const entries: ProjectTrustLevelEntry[] = []
  let cursor = 0
  let scanState = createTomlLineScanState()
  while (cursor <= text.length) {
    const newlineIndex = text.indexOf('\n', cursor)
    const lineEnd = newlineIndex === -1 ? text.length : newlineIndex
    const line = text.slice(cursor, lineEnd).replace(/\r$/, '')
    if (isTomlStructuralLine(scanState)) {
      const key = parseTomlKeyPath(line)
      if (
        key &&
        key.segments.length === 1 &&
        key.segments[0] === 'trust_level' &&
        line[key.end] === '='
      ) {
        const parsed = parseTrustLevelValue(text, cursor + key.end + 1)
        entries.push({
          value: parsed?.value ?? null,
          start: cursor,
          end: parsed?.end ?? cursor + line.length,
          line
        })
      }
    }
    scanState = updateTomlLineScanState(scanState, line)
    if (newlineIndex === -1) {
      break
    }
    cursor = newlineIndex + 1
  }
  return entries
}

function parseTrustLevelValue(
  text: string,
  offset: number
): { value: 'trusted' | 'untrusted'; end: number } | null {
  const parsed = parseTomlStringValue(text, offset)
  if (!parsed || (parsed.value !== 'trusted' && parsed.value !== 'untrusted')) {
    return null
  }
  const lineRest = /^[ \t]*(?:#[^\r\n]*)?(?=\r?(?:\n|$))/.exec(text.slice(parsed.end))
  return lineRest ? { value: parsed.value, end: parsed.end + lineRest[0].length } : null
}
