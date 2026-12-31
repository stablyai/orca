import { splitByteOrderMark } from '#shared/text/byte-order-mark'
import {
  createTomlLineScanState,
  getTomlTableHeader,
  isTomlStructuralLine,
  parseTomlSingleLineStringValue,
  updateTomlLineScanState
} from './config-toml-line-scan'
import { parseTomlKeyPath, parseTomlTableHeaderPath } from './config-toml-key-path'
import { isTomlContentLine } from './config-toml-syntax'

// Decode registration names so equivalent quoted headers reconcile as one entry.

export const CODEX_REGISTRATION_ROOTS = ['marketplaces', 'plugins'] as const

export type CodexRegistrationRoot = (typeof CODEX_REGISTRATION_ROOTS)[number]

export type CodexRegistrationField = {
  raw: string
  /** Multiline values cannot be rewritten by line edits. */
  multiline: boolean
  lineIndex: number
}

export type CodexRegistrationEntry = {
  key: string
  root: CodexRegistrationRoot
  name: string
  /** Line range of the `[root.name]` table itself; -1 when only subtables exist. */
  ownerStart: number
  ownerEnd: number
  /** The registration's full text, including any `[root.name.*]` subtables. */
  block: string
  fields: ReadonlyMap<string, CodexRegistrationField>
}

export function getCodexRegistrationKey(root: CodexRegistrationRoot, name: string): string {
  return `${root}:${name}`
}

export function readCodexRegistrationEntries(config: string): Map<string, CodexRegistrationEntry> {
  const lines = splitByteOrderMark(config).text.split('\n')
  const headers = scanTomlTableHeaders(lines)
  const entries = new Map<string, CodexRegistrationEntry>()
  for (let index = 0; index < headers.length; index += 1) {
    const header = headers[index]!
    const root = header.segments[0]
    const name = header.segments[1]
    // Array tables do not identify individual Codex registrations.
    if (header.isArray || !isCodexRegistrationRoot(root) || name === undefined) {
      continue
    }
    const end = headers[index + 1]?.index ?? lines.length
    const key = getCodexRegistrationKey(root, name)
    const isOwner = header.segments.length === 2
    const existing = entries.get(key)
    const block = readRegistrationBlock(lines, header.index, end)
    if (!existing) {
      entries.set(key, {
        key,
        root,
        name,
        ownerStart: isOwner ? header.index : -1,
        ownerEnd: isOwner ? end : -1,
        block,
        fields: isOwner ? readTomlTableFields(lines, header.index, end) : new Map()
      })
      continue
    }
    entries.set(key, {
      ...existing,
      // Keep the first owner table when invalid input repeats it.
      ownerStart: existing.ownerStart === -1 && isOwner ? header.index : existing.ownerStart,
      ownerEnd: existing.ownerStart === -1 && isOwner ? end : existing.ownerEnd,
      block: `${existing.block}\n\n${block}`,
      fields:
        existing.ownerStart === -1 && isOwner
          ? readTomlTableFields(lines, header.index, end)
          : existing.fields
    })
  }
  return entries
}

/**
 * Roots and registration keys a config defines other than through `[root.name]` headers, where an
 * appended `[root.name]` table would redefine a key. A root assigned whole (`root = { ... }`) or
 * declared as `[[root]]` takes no appended table; a name assigned or dotted under it (`root.name = ...`,
 * `root.name.enabled = ...`, or keys under a bare `[root]`) blocks only that name. Other names may
 * still get their own tables, as TOML allows beside dotted keys.
 */
export function readCodexRegistrationRootsDefinedOutsideTables(config: string): Set<string> {
  const roots = new Set<string>()
  let table: string[] = []
  let state = createTomlLineScanState()
  for (const line of splitByteOrderMark(config).text.split('\n')) {
    const structural = isTomlStructuralLine(state)
    state = updateTomlLineScanState(state, line)
    if (!structural) {
      continue
    }
    const header = getTomlTableHeader(line)
    if (header) {
      const parsed = parseTomlTableHeaderPath(header)
      table = parsed?.segments ?? []
      const root = table[0]
      if (parsed?.isArray && isCodexRegistrationRoot(root)) {
        roots.add(root)
      }
      continue
    }
    const key = parseTomlKeyPath(line)
    if (!key || line[key.end] !== '=') {
      continue
    }
    const path = [...table, ...key.segments]
    const root = path[0]
    if (table.length < 2 && isCodexRegistrationRoot(root)) {
      roots.add(path.length === 1 ? root : getCodexRegistrationKey(root, path[1]!))
    }
  }
  return roots
}

export function hasCodexRegistrationEntries(config: string): boolean {
  return readCodexRegistrationEntries(config).size > 0
}

function readRegistrationBlock(lines: string[], start: number, end: number): string {
  let state = createTomlLineScanState()
  let lastBodyLine = start
  for (let index = start; index < end; index += 1) {
    const line = lines[index] ?? ''
    if (isTomlContentLine(state, line)) {
      lastBodyLine = index
    }
    state = updateTomlLineScanState(state, line)
  }
  return lines
    .slice(start, lastBodyLine + 1)
    .join('\n')
    .trimEnd()
}

const REGISTRATION_TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[Tt ]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})?$/

function isRealCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) {
    return false
  }
  // Day 0 finds the previous month's end; setUTCFullYear avoids remapping years 0–99.
  const lastOfMonth = new Date(0)
  lastOfMonth.setUTCFullYear(year, month, 0)
  return day <= lastOfMonth.getUTCDate()
}

/** Ignore string quote style and trailing comments when comparing values. */
export function normalizeCodexRegistrationValue(raw: string): string {
  const stripped = stripTomlTrailingComment(raw)
  const quoted = parseTomlSingleLineStringValue(stripped, 0)
  return quoted && quoted.end === stripped.length ? `string:${quoted.value}` : stripped
}

/** Return timestamp milliseconds; malformed values cannot establish refresh ordering. */
export function parseCodexRegistrationTimestamp(raw: string): number | null {
  const stripped = stripTomlTrailingComment(raw)
  const quoted = parseTomlSingleLineStringValue(stripped, 0)
  const text = quoted && quoted.end === stripped.length ? quoted.value : stripped
  const match = REGISTRATION_TIMESTAMP_PATTERN.exec(text)
  // Date.parse rolls invalid dates forward, potentially making malformed values appear newer.
  if (!match || !isRealCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]))) {
    return null
  }
  const parsed = Date.parse(text.replace(' ', 'T'))
  return Number.isFinite(parsed) ? parsed : null
}

function isCodexRegistrationRoot(value: string | undefined): value is CodexRegistrationRoot {
  return (CODEX_REGISTRATION_ROOTS as readonly string[]).includes(value ?? '')
}

type TomlTableHeaderMarker = {
  index: number
  segments: string[]
  isArray: boolean
}

// Invalid headers still end the previous table so their fields cannot leak into it.
function scanTomlTableHeaders(lines: string[]): TomlTableHeaderMarker[] {
  const markers: TomlTableHeaderMarker[] = []
  let state = createTomlLineScanState()
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (isTomlStructuralLine(state)) {
      const header = getTomlTableHeader(line)
      if (header) {
        const table = parseTomlTableHeaderPath(header)
        markers.push({
          index,
          segments: table?.segments ?? [],
          isArray: table?.isArray ?? false
        })
      }
    }
    state = updateTomlLineScanState(state, line)
  }
  return markers
}

function readTomlTableFields(
  lines: string[],
  headerIndex: number,
  end: number
): Map<string, CodexRegistrationField> {
  const fields = new Map<string, CodexRegistrationField>()
  let state = createTomlLineScanState()
  let index = headerIndex + 1
  while (index < end) {
    const line = lines[index] ?? ''
    const parsed = isTomlStructuralLine(state) ? parseTomlKeyPath(line) : null
    const name = parsed?.segments.length === 1 ? parsed.segments[0] : null
    if (!parsed || !name || line[parsed.end] !== '=') {
      state = updateTomlLineScanState(state, line)
      index += 1
      continue
    }
    let raw = line.slice(parsed.end + 1).trim()
    state = updateTomlLineScanState(state, line)
    let valueEnd = index + 1
    while (!isTomlStructuralLine(state) && valueEnd < end) {
      const continuation = lines[valueEnd] ?? ''
      raw += `\n${continuation.trim()}`
      state = updateTomlLineScanState(state, continuation)
      valueEnd += 1
    }
    if (!fields.has(name)) {
      fields.set(name, {
        raw,
        multiline: valueEnd > index + 1,
        lineIndex: index
      })
    }
    index = valueEnd
  }
  return fields
}

function stripTomlTrailingComment(raw: string): string {
  let index = 0
  while (index < raw.length) {
    const char = raw[index]
    if (char === '#') {
      return raw.slice(0, index).trim()
    }
    if (char === '"' || char === "'") {
      const quoted = parseTomlSingleLineStringValue(raw, index)
      if (!quoted) {
        return raw.trim()
      }
      index = quoted.end
      continue
    }
    index += 1
  }
  return raw.trim()
}
