import type Database from '../../sqlite/sync-database'

const journalItemIndexesByDb = new WeakMap<
  Database.Database,
  { schemaVersion: number; names: ReadonlySet<string> }
>()

function readJournalItemIndexNames(db: Database.Database): ReadonlySet<string> {
  const schemaVersion = Number(db.pragma('schema_version', { simple: true }))
  const cached = journalItemIndexesByDb.get(db)
  if (cached && cached.schemaVersion === schemaVersion) {
    return cached.names
  }
  const rows = db.pragma("index_list('journal_items')")
  const names = new Set<string>()
  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (row && typeof row === 'object' && 'name' in row && typeof row.name === 'string') {
        names.add(row.name)
      }
    }
  }
  journalItemIndexesByDb.set(db, { schemaVersion, names })
  return names
}

/** Cached check for an additive `journal_items` index; refreshes automatically when `schema_version` changes. */
export function hasJournalLookupIndex(db: Database.Database, indexName: string): boolean {
  return readJournalItemIndexNames(db).has(indexName)
}
