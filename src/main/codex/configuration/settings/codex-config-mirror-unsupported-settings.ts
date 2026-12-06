import {
  createTomlLineScanState,
  getTomlTableHeader,
  isTomlStructuralLine,
  updateTomlLineScanState
} from '../toml/config-toml-line-scan'
import { parseTomlKeyPath, parseTomlTableHeaderPath } from '../toml/config-toml-key-path'
import { readFilteredTomlInlineTable, tomlValueStart } from '../toml/config-toml-inline-table'
import { isTomlContentLine } from '../toml/config-toml-syntax'

// Codex Desktop writes these; the CLI Orca launches rejects them and warns on every turn.
const DESKTOP_ONLY_PATHS = [
  ['computer_use', 'windows', 'always_allowed_app_ids'],
  ['sandbox_workspace_write', 'notify']
]

function startsWithPath(path: readonly string[], prefix: readonly string[]): boolean {
  return prefix.length <= path.length && prefix.every((segment, index) => segment === path[index])
}

function isDesktopOnly(path: readonly string[]): boolean {
  return DESKTOP_ONLY_PATHS.some((target) => startsWithPath(path, target))
}

function afterLine(source: string, start: number): number {
  const newline = source.indexOf('\n', start)
  return newline === -1 ? source.length : newline + 1
}

export function omitUnsupportedDesktopCodexSettings(config: string): string {
  const bom = config.startsWith('\uFEFF') ? '\uFEFF' : ''
  const kept: string[] = [bom]
  let scanState = createTomlLineScanState()
  let table: readonly string[] | null = []
  let skippingTable = false
  let skippingValue = false
  let skippedTriviaStart: number | null = null

  for (let next = bom.length; next < config.length;) {
    const start = next
    next = afterLine(config, start)
    const line = config.slice(start, next)
    if (isTomlStructuralLine(scanState)) {
      skippingValue = false
      const header = getTomlTableHeader(line)
      if (skippingTable && !header) {
        skippedTriviaStart = isTomlContentLine(scanState, line)
          ? null
          : (skippedTriviaStart ?? start)
      }
      if (header) {
        table = parseTomlTableHeaderPath(header)?.segments ?? null
        skippingTable = table !== null && isDesktopOnly(table)
        if (!skippingTable && skippedTriviaStart !== null) {
          const trivia = config.slice(skippedTriviaStart, start)
          // A matching blank separator may already precede the omitted table.
          if (trivia.includes('#') || trivia !== kept.at(-1)) {
            kept.push(trivia)
          }
        }
        skippedTriviaStart = null
      } else if (table !== null) {
        const key = parseTomlKeyPath(line)
        if (key && line[key.end] === '=') {
          const full = [...table, ...key.segments]
          skippingValue = isDesktopOnly(full)
          const open = tomlValueStart(line, key.end)
          if (line[open] === '{') {
            const omitted = DESKTOP_ONLY_PATHS.find((path) => startsWithPath(path, full))
            const inline = readFilteredTomlInlineTable(
              config,
              start + open,
              omitted?.slice(full.length)
            )
            if (inline) {
              next = afterLine(config, inline.end)
              if (!skippingTable && !skippingValue) {
                kept.push(`${line.slice(0, open)}${inline.text}${config.slice(inline.end, next)}`)
              }
              continue
            }
          }
        }
      }
    }
    if (!skippingTable && !skippingValue) {
      kept.push(line)
    }
    scanState = updateTomlLineScanState(scanState, line)
  }
  if (skippedTriviaStart !== null && config.includes('#', skippedTriviaStart)) {
    kept.push(config.slice(skippedTriviaStart))
  }
  return kept.join('')
}
