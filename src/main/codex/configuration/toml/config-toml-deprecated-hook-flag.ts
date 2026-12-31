import { splitByteOrderMark } from '#shared/text/byte-order-mark'
import { parseTomlKeyPath } from './config-toml-key-path'
import {
  isTomlStructuralLine,
  createTomlLineScanState,
  updateTomlLineScanState
} from './config-toml-line-scan'
import { getTomlSections } from './config-toml-runtime-owned-sections'

type DeprecatedHookFlagMatch = {
  index: number
  keyEnd: number
  valueEnd: number
}

export function normalizeDeprecatedCodexHookFeatureFlag(config: string): string {
  if (!config.includes('codex_hooks')) {
    return config
  }

  // A BOM would hide the first root key, such as an explicit `features.hooks`.
  const { bom, text } = splitByteOrderMark(config)
  const lines = text.split('\n')
  const sections = getTomlSections(text)
  const deprecatedKeys: DeprecatedHookFlagMatch[] = []
  let hasHooksKey = false

  // Scan root dotted keys and every `[features]` section together so a `hooks`
  // key in one scope prevents renaming `codex_hooks` in another scope.
  if (
    collectFeatureLines(
      lines,
      0,
      sections[0]?.start ?? lines.length,
      ['features'],
      deprecatedKeys
    )
  ) {
    hasHooksKey = true
  }
  for (let index = 0; index < sections.length; index += 1) {
    const { start, table } = sections[index]!
    if (
      table &&
      !table.isArray &&
      table.segments.length === 1 &&
      table.segments[0] === 'features'
    ) {
      if (
        collectFeatureLines(
          lines,
          start + 1,
          sections[index + 1]?.start ?? lines.length,
          [],
          deprecatedKeys
        )
      ) {
        hasHooksKey = true
      }
    }
  }

  const firstDeprecated = hasHooksKey ? undefined : deprecatedKeys.shift()
  if (firstDeprecated) {
    const { index, keyEnd } = firstDeprecated
    const line = lines[index]!
    const renamedKey = line.slice(0, keyEnd).replace(/[^"'.\s]+(?=["']?\s*$)/, 'hooks')
    lines[index] = `${renamedKey}${line.slice(keyEnd)}`
  }

  // Reverse order keeps earlier line indices valid while splicing removed keys.
  for (const { index, valueEnd } of deprecatedKeys.toReversed()) {
    lines.splice(index, valueEnd - index)
  }

  return bom + lines.join('\n')
}

function collectFeatureLines(
  lines: readonly string[],
  start: number,
  end: number,
  parentPath: readonly string[],
  deprecatedKeys: DeprecatedHookFlagMatch[]
): boolean {
  let hasHooksKey = false
  let scan = createTomlLineScanState()
  for (let index = start; index < end; index += 1) {
    const line = lines[index]!
    const key = isTomlStructuralLine(scan) ? parseTomlKeyPath(line) : null
    scan = updateTomlLineScanState(scan, line)
    if (
      !key ||
      key.segments.length !== parentPath.length + 1 ||
      parentPath.some((segment, depth) => key.segments[depth] !== segment) ||
      line[key.end] !== '='
    ) {
      continue
    }
    const name = key.segments.at(-1)
    if (name === 'hooks') {
      hasHooksKey = true
    } else if (name === 'codex_hooks') {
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
  return hasHooksKey
}
