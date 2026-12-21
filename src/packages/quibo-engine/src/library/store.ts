import type { LibraryDatabase, LibraryEntry, LibraryQuery, LibraryStore } from './types'

const DEFAULT_LIMIT = 200

type Row = {
  id: string
  source: string
  kind: LibraryEntry['kind']
  path: string
  title: string
  summary: string
  body: string
  version: string
}

const COLUMNS = 'id, source, kind, path, title, summary, body, version'

/** Search cache in the engine's Postgres; moving to the cloud database changes only the DSN. */
export function createPgLibraryStore(db: LibraryDatabase): LibraryStore {
  return {
    replaceSource: (source, entries) =>
      db.transaction(async (tx) => {
        await tx.query('DELETE FROM library_entries WHERE source = $1', [source])
        for (const entry of entries) {
          await tx.query(
            `INSERT INTO library_entries (${COLUMNS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              entry.id,
              entry.source,
              entry.kind,
              entry.path,
              entry.title,
              entry.summary,
              entry.body,
              entry.version
            ]
          )
        }
      }),
    search: async (query) => {
      const params: unknown[] = []
      const where: string[] = []
      const text = query.text?.trim()
      if (text) {
        params.push(text)
        where.push(`search @@ websearch_to_tsquery('simple', $${params.length})`)
      }
      if (query.kind) {
        params.push(query.kind)
        where.push(`kind = $${params.length}`)
      }
      if (query.source) {
        params.push(query.source)
        where.push(`source = $${params.length}`)
      }
      params.push(query.limit ?? DEFAULT_LIMIT)
      const order = text
        ? `ts_rank(search, websearch_to_tsquery('simple', $1)) DESC, title`
        : 'kind, title'
      return db.query<Row>(
        `SELECT ${COLUMNS} FROM library_entries ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ${order} LIMIT $${params.length}`,
        params
      )
    },
    clear: async () => {
      await db.query('DELETE FROM library_entries')
    }
  }
}

function matches(entry: LibraryEntry, query: LibraryQuery): boolean {
  if (query.kind && entry.kind !== query.kind) {
    return false
  }
  if (query.source && entry.source !== query.source) {
    return false
  }
  const terms = (query.text ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const haystack = `${entry.title}\n${entry.body}`.toLowerCase()
  return terms.every((term) => haystack.includes(term))
}

export function createMemoryLibraryStore(): LibraryStore {
  let entries: LibraryEntry[] = []
  return {
    replaceSource: async (source, next) => {
      entries = [...entries.filter((entry) => entry.source !== source), ...next]
    },
    search: async (query) =>
      entries
        .filter((entry) => matches(entry, query))
        .sort((a, b) => a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title))
        .slice(0, query.limit ?? DEFAULT_LIMIT),
    clear: async () => {
      entries = []
    }
  }
}
