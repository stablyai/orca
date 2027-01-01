import { isDeepStrictEqual } from 'node:util'
import { parse as parseToml } from 'smol-toml'
import { splitByteOrderMark } from '#shared/text/byte-order-mark'
import {
  createTomlLineScanState,
  getTomlTableHeader,
  isTomlStructuralLine,
  joinPreservingTrailingNewline,
  updateTomlLineScanState,
  withCrLine,
  withTrailingCr
} from '../toml/config-toml-line-scan'
import { parseTomlKeyPath, parseTomlTableHeaderPath } from '../toml/config-toml-key-path'
import { findTablePlacement } from './codex-config-table-placement'

// Qualify table keys so baseline/update entries cannot collide with top-level settings.
export function tableStructuredKey(table: string, key: string): string {
  return `${table}.${key}`
}

/** Skips an update that would break a loadable file or change more than its own setting. */
export function upsertPromotedSettingsInContent(
  content: string,
  updates: Map<string, string>
): string {
  const result = applyPromotedSettings(content, updates)
  const others = result === content ? null : parseOtherSettings(content, updates)
  if (others === null || isDeepStrictEqual(parseOtherSettings(result, updates), others)) {
    return result
  }
  const single = [...updates].map((update) => new Map([update]))
  return single.length === 1 ? content : single.reduce(upsertPromotedSettingsInContent, content)
}

/** The parsed file with the updated settings blanked, or null when it does not load. */
function parseOtherSettings(content: string, updates: Map<string, string>): object | null {
  try {
    const config: Record<string, unknown> = parseToml(content)
    for (const key of updates.keys()) {
      const [name = '', child] = key.split('.')
      config[name] = child ? { ...Object(config[name]), [child]: null } : null
    }
    return config
  } catch {
    return null
  }
}

function applyPromotedSettings(content: string, updates: Map<string, string>): string {
  const topLevelUpdates = new Map<string, string>()
  const tableUpdates = new Map<string, Map<string, string>>()
  for (const [structuredKey, raw] of updates) {
    const dot = structuredKey.indexOf('.')
    if (dot === -1) {
      topLevelUpdates.set(structuredKey, raw)
      continue
    }
    const table = structuredKey.slice(0, dot)
    const keys = tableUpdates.get(table) ?? new Map<string, string>()
    tableUpdates.set(table, keys.set(structuredKey.slice(dot + 1), raw))
  }
  let result =
    topLevelUpdates.size > 0 ? upsertTopLevelSettingsInContent(content, topLevelUpdates) : content
  for (const [table, keys] of tableUpdates) {
    result = upsertTableSettingsInContent(result, table, keys)
  }
  return result
}

function upsertTopLevelSettingsInContent(content: string, updates: Map<string, string>): string {
  const { bom, text } = splitByteOrderMark(content)
  const lines = text.split('\n')
  let state = createTomlLineScanState()
  let preambleEnd = lines.length
  let inPreamble = true
  const keyLineIndexes = new Map<string, number>()
  const tableDefinedKeys = new Set<string>()
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (isTomlStructuralLine(state)) {
      const header = getTomlTableHeader(line)
      if (header) {
        if (inPreamble) {
          preambleEnd = index
          inPreamble = false
        }
        const first = parseTomlTableHeaderPath(header)?.segments[0]
        if (first && updates.has(first)) {
          tableDefinedKeys.add(first)
        }
      } else if (inPreamble) {
        const parsed = parseTomlKeyPath(line)
        if (parsed && line[parsed.end] === '=') {
          const key = parsed.segments[0]
          if (parsed.segments.length === 1 && updates.has(key)) {
            keyLineIndexes.set(key, index)
          } else if (parsed.segments.length > 1) {
            // Root dotted keys implicitly define `key` as a table.
            tableDefinedKeys.add(key)
          }
        }
      }
    }
    state = updateTomlLineScanState(state, line)
  }

  // Preserve CRLF on inserted lines to avoid mixed endings in Windows configs.
  const usesCrlf = text.includes('\r\n')
  const insertions: string[] = []
  for (const [key, raw] of updates) {
    // A root scalar cannot coexist with a table of the same name.
    if (tableDefinedKeys.has(key)) {
      continue
    }
    const existingIndex = keyLineIndexes.get(key)
    const rendered = `${key} = ${raw}`
    if (existingIndex !== undefined) {
      lines[existingIndex] = lines[existingIndex]?.endsWith('\r') ? `${rendered}\r` : rendered
    } else {
      insertions.push(usesCrlf ? `${rendered}\r` : rendered)
    }
  }
  if (insertions.length > 0) {
    let insertAt = preambleEnd
    while (insertAt > 0 && (lines[insertAt - 1] ?? '').trim() === '') {
      insertAt -= 1
    }
    if (insertAt === preambleEnd && preambleEnd < lines.length) {
      insertions.push(usesCrlf ? '\r' : '')
    }
    lines.splice(insertAt, 0, ...insertions)
  }
  return `${bom}${joinPreservingTrailingNewline(lines, usesCrlf)}`
}

/** Preserve existing key form; otherwise use the bare table, dotted preamble, then a new EOF table. */
export function upsertTableSettingsInContent(
  content: string,
  table: string,
  updates: Map<string, string>
): string {
  const { bom, text } = splitByteOrderMark(content)
  const lines = text.split('\n')
  const placement = findTablePlacement(lines, { name: table, keys: updates })
  const usesCrlf = text.includes('\r\n')
  const missing: string[] = []
  for (const [key, raw] of updates) {
    const dottedIndex = placement.dottedKeyIndexes.get(key)
    const bareIndex = placement.bareKeyIndexes.get(key)
    if (dottedIndex !== undefined) {
      lines[dottedIndex] = withTrailingCr(lines[dottedIndex]!, `${table}.${key} = ${raw}`)
    } else if (bareIndex !== undefined) {
      lines[bareIndex] = withTrailingCr(lines[bareIndex]!, `${key} = ${raw}`)
    } else if (!placement.blockedAbsentKeys.has(key)) {
      missing.push(`${key} = ${raw}`)
    }
  }
  if (missing.length > 0) {
    insertMissingTableSettings(lines, table, missing, placement, usesCrlf)
  }
  return `${bom}${joinPreservingTrailingNewline(lines, usesCrlf)}`
}

function insertMissingTableSettings(
  lines: string[],
  table: string,
  assignments: string[],
  placement: ReturnType<typeof findTablePlacement>,
  usesCrlf: boolean
): void {
  const insert = (index: number, added: string[]) =>
    lines.splice(index, 0, ...added.map((line) => withCrLine(line, usesCrlf)))
  if (placement.headerIndex !== -1) {
    // Insert before the next header: bare keys after a subtable header would belong to that subtable.
    const bodyStart = placement.headerIndex + 1
    insert(indexAfterContent(lines, placement.bodyEndIndex, bodyStart), assignments)
  } else if (placement.lastDottedKeyIndex !== -1) {
    const dotted = assignments.map((assignment) => `${table}.${assignment}`)
    insert(placement.lastDottedKeyIndex + 1, dotted)
  } else if (!placement.blocksNewTable) {
    const appendAt = indexAfterContent(lines, lines.length)
    const block = [`[${table}]`, ...assignments]
    insert(appendAt, appendAt > 0 ? ['', ...block] : block)
  }
}

/** The line after the last one with text before `end`, so blank lines stay below what is inserted. */
function indexAfterContent(lines: string[], end: number, start = 0): number {
  let index = end
  while (index > start && (lines[index - 1] ?? '').trim() === '') {
    index -= 1
  }
  return index
}
