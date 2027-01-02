import {
  createTomlLineScanState,
  getTomlTableHeader,
  isTomlStructuralLine,
  updateTomlLineScanState
} from '../toml/config-toml-line-scan'
import {
  parseTomlKeyPath,
  parseTomlTableHeaderPath,
  readAssignedTomlKeyPath
} from '../toml/config-toml-key-path'

/** Where one table's settings stand in a config; an index is -1 when the config has no such line. */
type TablePlacement = {
  /** Lines of `key = …` inside the table's own `[table]` body. */
  bareKeyIndexes: Map<string, number>
  /** Lines of `table.key = …` before the first header. */
  dottedKeyIndexes: Map<string, number>
  /** Keys that are tables themselves, so they cannot take a plain value. */
  blockedAbsentKeys: Set<string>
  /** An inline or array definition of the table; a plain `[table]` would define it twice. */
  blocksNewTable: boolean
  headerIndex: number
  bodyEndIndex: number
  /** Last line of the last `table.…` value before the first header. */
  lastDottedKeyIndex: number
}

type SoughtTable = { name: string; keys: ReadonlyMap<string, unknown> }

type Section = 'preamble' | 'table body' | 'other table'

export function findTablePlacement(lines: readonly string[], sought: SoughtTable): TablePlacement {
  const placement: TablePlacement = {
    bareKeyIndexes: new Map(),
    dottedKeyIndexes: new Map(),
    blockedAbsentKeys: new Set(),
    blocksNewTable: false,
    headerIndex: -1,
    bodyEndIndex: -1,
    lastDottedKeyIndex: -1
  }
  let state = createTomlLineScanState()
  let section: Section = 'preamble'
  let inDottedKeyValue = false
  for (const [index, line] of lines.entries()) {
    if (isTomlStructuralLine(state)) {
      inDottedKeyValue = false
      const header = getTomlTableHeader(line)
      if (header) {
        if (section === 'table body') {
          placement.bodyEndIndex = index
        }
        section = readHeader(placement, sought, header, index)
      } else if (section === 'preamble') {
        inDottedKeyValue = readPreambleLine(placement, sought, line, index)
      } else if (section === 'table body') {
        readBodyLine(placement, sought, line, index)
      }
    } else if (inDottedKeyValue) {
      // Advance past continuation lines so new keys are not spliced inside a multiline value.
      placement.lastDottedKeyIndex = index
    }
    state = updateTomlLineScanState(state, line)
  }
  if (section === 'table body') {
    placement.bodyEndIndex = lines.length
  }
  return placement
}

/** The section the header opens; only the table's first `[table]` counts as its body. */
function readHeader(
  placement: TablePlacement,
  { name, keys }: SoughtTable,
  header: string,
  index: number
): Section {
  const table = parseTomlTableHeaderPath(header)
  if (table?.segments[0] !== name) {
    return 'other table'
  }
  if (table.segments.length > 1) {
    blockKey(placement, keys, table.segments[1])
    return 'other table'
  }
  if (table.isArray) {
    placement.blocksNewTable = true
    return 'other table'
  }
  if (placement.headerIndex !== -1) {
    return 'other table'
  }
  placement.headerIndex = index
  return 'table body'
}

/** Whether the line starts a `table.…` value, which may run over the next lines. */
function readPreambleLine(
  placement: TablePlacement,
  { name, keys }: SoughtTable,
  line: string,
  index: number
): boolean {
  const [table, key, ...deeper] = readAssignedTomlKeyPath(line)
  if (table !== name) {
    return false
  }
  if (key === undefined) {
    placement.blocksNewTable = true
    return false
  }
  // Any dotted key implicitly defines its table, including keys outside the promotion allowlist.
  placement.lastDottedKeyIndex = index
  if (deeper.length > 0) {
    blockKey(placement, keys, key)
  } else if (key && keys.has(key)) {
    placement.dottedKeyIndexes.set(key, index)
  }
  return true
}

function readBodyLine(
  placement: TablePlacement,
  { keys }: SoughtTable,
  line: string,
  index: number
): void {
  const parsed = parseTomlKeyPath(line)
  const key = parsed?.segments[0]
  if (!parsed || !key || !keys.has(key)) {
    return
  }
  if (parsed.segments.length > 1) {
    placement.blockedAbsentKeys.add(key)
  } else if (line[parsed.end] === '=') {
    placement.bareKeyIndexes.set(key, index)
  }
}

function blockKey(
  { blockedAbsentKeys }: TablePlacement,
  keys: SoughtTable['keys'],
  key: string | undefined
): void {
  if (key && keys.has(key)) {
    blockedAbsentKeys.add(key)
  }
}
