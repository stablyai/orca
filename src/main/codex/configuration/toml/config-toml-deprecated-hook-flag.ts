import { parseTomlKeyPath } from './config-toml-key-path'
import {
  isTomlStructuralLine,
  createTomlLineScanState,
  updateTomlLineScanState
} from './config-toml-line-scan'
import { getTomlSections } from './config-toml-runtime-owned-sections'

export function normalizeDeprecatedCodexHookFeatureFlag(config: string): string {
  if (!config.includes('codex_hooks')) {
    return config
  }

  const lines = config.split('\n')
  const sections = getTomlSections(config)
  // Reverse order keeps earlier section starts valid after splicing removed keys.
  for (let index = sections.length - 1; index >= 0; index -= 1) {
    const { start, table } = sections[index]!
    if (
      table &&
      !table.isArray &&
      table.segments.length === 1 &&
      table.segments[0] === 'features'
    ) {
      normalizeFeatureSectionLines(lines, start + 1, sections[index + 1]?.start ?? lines.length)
    }
  }
  return lines.join('\n')
}

function normalizeFeatureSectionLines(lines: string[], start: number, end: number): void {
  const deprecatedKeys: { index: number; keyEnd: number; valueEnd: number }[] = []
  let hasHooksKey = false
  let scan = createTomlLineScanState()
  for (let index = start; index < end; index += 1) {
    const line = lines[index]!
    const key = isTomlStructuralLine(scan) ? parseTomlKeyPath(line) : null
    scan = updateTomlLineScanState(scan, line)
    if (!key || key.segments.length !== 1 || line[key.end] !== '=') {
      continue
    }
    if (key.segments[0] === 'hooks') {
      hasHooksKey = true
    } else if (key.segments[0] === 'codex_hooks') {
      let valueEnd = index + 1
      while (!isTomlStructuralLine(scan) && valueEnd < end) {
        scan = updateTomlLineScanState(scan, lines[valueEnd]!)
        valueEnd += 1
      }
      if (isTomlStructuralLine(scan)) {
        deprecatedKeys.push({ index, keyEnd: key.end, valueEnd })
      }
      index = valueEnd - 1
    }
  }

  const firstDeprecated = hasHooksKey ? undefined : deprecatedKeys.shift()
  if (firstDeprecated) {
    const { index, keyEnd } = firstDeprecated
    const line = lines[index]!
    const rawKey = line.slice(0, keyEnd).trim()
    const quote = rawKey[0] === '"' || rawKey[0] === "'" ? rawKey[0] : ''
    lines[index] = line.replace(rawKey, `${quote}hooks${quote}`)
  }

  for (const { index, valueEnd } of deprecatedKeys.toReversed()) {
    lines.splice(index, valueEnd - index)
  }
}
