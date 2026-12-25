import type Database from '../../../sqlite/sync-database'

export type JournalIndexedTable =
  | 'journal_items'
  | 'journal_submission_attempts'
  | 'journal_queue_cards'

const journalIndexesByDb = new WeakMap<
  Database.Database,
  {
    present: Set<string>
    schemaVersion: number
    byTable: Map<JournalIndexedTable, ReadonlySet<string>>
  }
>()

function readJournalTableIndexNames(
  db: Database.Database,
  table: JournalIndexedTable
): ReadonlySet<string> {
  const schemaVersion = Number(db.pragma('schema_version', { simple: true }))
  let cached = journalIndexesByDb.get(db)
  if (!cached || cached.schemaVersion !== schemaVersion) {
    cached = {
      present: cached?.present ?? new Set(),
      schemaVersion,
      byTable: new Map()
    }
    journalIndexesByDb.set(db, cached)
  }
  const existing = cached.byTable.get(table)
  if (existing) {
    return existing
  }
  const rows = db.pragma(`index_list('${table}')`)
  const names = new Set<string>()
  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (row && typeof row === 'object' && 'name' in row && typeof row.name === 'string') {
        names.add(row.name)
        cached.present.add(row.name)
      }
    }
  }
  cached.byTable.set(table, names)
  return names
}

/** Cached check for an additive index on a journal table; positive hits stay cached, misses refresh on `schema_version` changes. */
export function hasJournalTableIndex(
  db: Database.Database,
  table: JournalIndexedTable,
  indexName: string
): boolean {
  // Additive indexes are never dropped on a live connection, so positive hits skip `PRAGMA schema_version`.
  if (journalIndexesByDb.get(db)?.present.has(indexName)) {
    return true
  }
  return readJournalTableIndexNames(db, table).has(indexName)
}

/** Cached check for an additive `journal_items` index; refreshes automatically when `schema_version` changes. */
export function hasJournalLookupIndex(db: Database.Database, indexName: string): boolean {
  return hasJournalTableIndex(db, 'journal_items', indexName)
}
