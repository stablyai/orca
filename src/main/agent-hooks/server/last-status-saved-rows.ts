import type { KeyedJsonRow } from '../../sqlite/row-cache/keyed-json-row-cache'
import { parseKeyedJsonRows } from '../../sqlite/row-cache/keyed-json-row-cache'
import { LAST_STATUS_FILE_VERSION } from './server-constants'
import type { LastStatusFile } from './server-types'

type RowKind = 'entry' | 'commitment' | 'exits' | 'exit'
export const ROW_KEY_SEPARATOR = '\u0001'
const LEGACY_ROW_KEY_SEPARATOR = '\u0000'

// Follows LAST_STATUS_FILE_VERSION (a mismatched cache rebuilds empty, as the file did); the
// low digits version the row layout.
// The key separator is part of the SQLite row format. Bump the cache schema so an older build
// cannot silently read or overwrite rows written with the new separator.
export const LAST_STATUS_SCHEMA_VERSION = LAST_STATUS_FILE_VERSION * 100 + 3

export const rowKey = (kind: RowKind, key: string): string => `${kind}${ROW_KEY_SEPARATOR}${key}`

export function parseRowKey(id: string): { kind: string; key: string } | null {
  const separator = id.indexOf(ROW_KEY_SEPARATOR)
  const legacySeparator = id.indexOf(LEGACY_ROW_KEY_SEPARATOR)
  const indexes = [separator, legacySeparator].filter((value) => value >= 0)
  const index = indexes.length > 0 ? Math.min(...indexes) : -1
  if (index < 0) {
    return null
  }
  return { kind: id.slice(0, index), key: id.slice(index + 1) }
}

/** One row per pane entry and per authority commitment, plus the exit list. */
export function rowsOf(file: LastStatusFile): KeyedJsonRow[] {
  const rows: KeyedJsonRow[] = []
  for (const [key, value] of Object.entries(file.entries)) {
    rows.push({ key: rowKey('entry', key), json: JSON.stringify(value) })
  }
  for (const [key, value] of Object.entries(file.authorityCommitments ?? {})) {
    rows.push({ key: rowKey('commitment', key), json: JSON.stringify(value) })
  }
  if (file.agentExits && file.agentExits.length > 0) {
    rows.push({ key: rowKey('exits', ''), json: JSON.stringify(file.agentExits) })
  }
  return rows
}

/** The last-status document the rows hold; an unreadable row is dropped (a save deletes it). */
export function assemble(rows: readonly KeyedJsonRow[]): Required<LastStatusFile> {
  const file: Required<LastStatusFile> = {
    version: LAST_STATUS_FILE_VERSION,
    entries: {},
    authorityCommitments: {},
    agentExits: []
  }
  for (const { key: id, value } of parseKeyedJsonRows(rows)) {
    const parsed = parseRowKey(id)
    if (!parsed) {
      continue
    }
    const { kind, key } = parsed
    if (kind === 'entry') {
      Object.assign(file.entries, { [key]: value })
    } else if (kind === 'commitment') {
      Object.assign(file.authorityCommitments, { [key]: value })
    } else if (kind === 'exits' && Array.isArray(value)) {
      file.agentExits = value
    }
  }
  return file
}

export function* selectedStatusEntries<K, V>(
  map: ReadonlyMap<K, V>,
  keys?: readonly K[]
): Iterable<[K, V]> {
  if (!keys) {
    yield* map
    return
  }
  for (const key of keys) {
    const value = map.get(key)
    if (value !== undefined) {
      yield [key, value]
    }
  }
}
