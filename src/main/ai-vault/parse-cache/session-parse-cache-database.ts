// Scanner-owned per-transcript rows persist changes without rewriting or capping the full working set.
import { isSqliteCorruption } from '../../sqlite/sqlite-read-failure'
import { hardenSqliteDatabaseFiles } from '../../sqlite/harden-database-files'
import { SqliteIdleShrinkTimer } from '../../sqlite/row-cache/sqlite-idle-shrink-timer'
import type SyncDatabase from '../../sqlite/sync-database'
import {
  openVersionedCacheDatabase,
  removeVersionedCacheDatabase
} from '../../sqlite/versioned-cache-database'
import type {
  PersistedSessionParseCacheEntry,
  SessionScopeCwdLookup,
  SessionScopeCwdStamp
} from './session-parse-cache-store'
import { readScopeCwdRows, writeScopeCwdRows } from './session-scope-cwds-table'
import { ensureSideTables } from './session-resume-points-table'
import { parsePersistedSessionParseCacheRow } from './session-parse-cache-row'
import { activeParseCacheTrace, traceUnscopedParseCacheError } from './session-parse-cache-trace'
import {
  rowsRepairSql,
  SESSION_PARSE_CACHE_SCHEMA_SQL as SCHEMA_SQL
} from './session-parse-cache-schema'

// Bump for row-layout or cached-semantic changes; each version keeps its own database file.
export const SESSION_PARSE_CACHE_SCHEMA_VERSION = 10

const ROWS_REPAIR_ENTRIES: readonly [versionKey: string, rowFilter: string][] = [
  ['grok_rows_version', "rows.path GLOB '*[/\\]summary.json'"],
  ['grok_query_unicode_rows_version', "rows.path GLOB '*[/\\]summary.json'"],
  ['pi_title_rows_version', `instr(rows.session, '"agent":"pi"') > 0`],
  ['codebuddy_title_rows_version', "rows.path GLOB '*[/\\].codebuddy[/\\]projects[/\\]*'"],
  [
    'claude_harness_title_rows_version',
    `instr(rows.session, '"agent":"claude"') > 0 AND instr(rows.session, '"title":"<') > 0`
  ],
  ['copilot_usage_rows_version', `instr(rows.session, '"agent":"copilot"') > 0`],
  [
    'opencode_json_parts_rows_version',
    `instr(rows.session, '"agent":"opencode"') > 0 AND rows.path GLOB '*.json'`
  ],
  ['copilot_synthetic_turn_rows_version', `instr(rows.session, '"agent":"copilot"') > 0`],
  [
    'cursor_metadata_title_rows_version',
    `instr(rows.session, '"agent":"cursor"') > 0 AND instr(rows.session, '"title":"<') > 0`
  ],
  ['orca_journal_context_clear_rows_version', "rows.path GLOB '*#orca-journal:*'"],
  [
    'opencode_cache_tokens_rows_version',
    `instr(rows.session, '"agent":"opencode"') > 0 OR instr(rows.session, '"agent":"opencode2"') > 0 OR instr(rows.session, '"agent":"zcode"') > 0`
  ],
  [
    'claude_response_usage_rows_version',
    `instr(rows.session, '"agent":"claude"') > 0 OR instr(rows.session, '"agent":"qoder"') > 0`
  ],
  [
    'tool_result_title_rows_version',
    `((instr(rows.session, '"agent":"claude"') > 0 OR instr(rows.session, '"agent":"qoder"') > 0) AND instr(rows.session, '"titleKind":"fallback"') > 0) OR instr(rows.session, '"agent":"droid"') > 0 OR instr(rows.session, '"agent":"jcode"') > 0`
  ],
  ['dsh_salvaged_prefix_rows_version', "rows.session = 'null' AND rows.path GLOB '*.jsonl.zstd'"],
  [
    // Codex rows cached with request context; their resume points drop as orphans on open.
    'codex_request_context_rows_version',
    `instr(rows.session, '"agent":"codex"') > 0 AND (instr(rows.session, '"title":"#') > 0 OR instr(rows.session, '"title":"<') > 0 OR instr(rows.session, '"lastUserPrompt":"#') > 0 OR instr(rows.session, '"lastUserPrompt":"<') > 0 OR instr(rows.session, '"role":"user","text":"#') > 0 OR instr(rows.session, '"role":"user","text":"<') > 0)`
  ]
]
const ROWS_REPAIR_SQL = ROWS_REPAIR_ENTRIES.map(([key, filter]) => rowsRepairSql(key, filter)).join(
  ''
)
// Rows hold transcript-derived preview text; keep the directory user-only.
const PRIVATE_DIRECTORY_MODE = 0o700
// A ~2.3 KB row fills most of a 4 KB page; 8 KB pages fit three.
const PAGE_SIZE = 8192

export class SessionParseCacheDatabase {
  private db: SyncDatabase | null
  private recovered = false
  private readonly idleShrink = new SqliteIdleShrinkTimer()

  constructor(private readonly path: string) {
    this.db = openDatabase(path)
    this.idleShrink.schedule(() => this.db)
  }

  read(path: string): PersistedSessionParseCacheEntry | undefined {
    return this.run(
      (db) => {
        const row = db
          .prepare(
            'SELECT mtime_ms, size_bytes, platform, sidecar, session, skipped_records FROM rows WHERE path = ?'
          )
          .get(path)
        if (row === undefined) {
          return undefined
        }
        const entry = parsePersistedSessionParseCacheRow([
          path,
          {
            mtimeMs: row.mtime_ms,
            sizeBytes: row.size_bytes,
            platform: row.platform,
            sidecar: typeof row.sidecar === 'string' ? JSON.parse(row.sidecar) : undefined,
            session: typeof row.session === 'string' ? JSON.parse(row.session) : undefined,
            skippedRecords:
              typeof row.skipped_records === 'string' ? JSON.parse(row.skipped_records) : undefined
          }
        ])
        return entry?.[1]
      },
      undefined,
      1
    )
  }

  /** Read parse and scope cwds without decoding cached sessions. */
  readScopeCwds(paths: readonly string[]) {
    const parsed = this.run((db) => readScopeCwdRows(db, paths, 'parsed'), undefined, paths.length)
    const read = this.run((db) => readScopeCwdRows(db, paths, 'read'), undefined, paths.length)
    const found = parsed ?? new Map<string, SessionScopeCwdLookup>()
    for (const [path, row] of read ?? []) {
      found.set(path, { ...found.get(path), ...row })
    }
    return { found, parsed: parsed !== undefined, read: read !== undefined }
  }

  writeScopeCwds(rows: readonly [string, SessionScopeCwdStamp][], seenAt: number): void {
    this.run((db) => writeScopeCwdRows(db, rows, seenAt), undefined, rows.length)
  }

  /** One transaction; callers chunk for event-loop fairness, and keepExisting preserves stored rows. */
  write(
    rows: readonly [string, PersistedSessionParseCacheEntry][],
    seenAt: number,
    keepExisting = false
  ): void {
    this.run(
      (db) => {
        const insert = db.prepare(
          `INSERT OR ${keepExisting ? 'IGNORE' : 'REPLACE'} INTO rows(path, mtime_ms, size_bytes, platform, sidecar, session, skipped_records, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        this.runTransaction(db, () => {
          for (const [path, entry] of rows) {
            insert.run(
              path,
              entry.mtimeMs,
              entry.sizeBytes,
              entry.platform,
              entry.sidecar === undefined ? null : JSON.stringify(entry.sidecar),
              JSON.stringify(entry.session),
              JSON.stringify(entry.skippedRecords ?? []),
              seenAt
            )
          }
        })
      },
      undefined,
      rows.length
    )
  }

  delete(pathOrPaths: string | readonly string[]): void {
    this.mutatePaths(
      pathOrPaths,
      (t) => `DELETE FROM ${t} WHERE path = ?`,
      (p) => [p]
    )
  }

  /** Return stale paths oldest first so successive batches make progress. */
  pathsSeenBefore(cutoff: number, limit: number, excludeGlob: string): string[] {
    return this.run(
      (db) =>
        db
          .prepare(
            // Paths are unique per table, so each table's oldest `limit` rows hold every path of
            // the combined oldest `limit`; this bounds grouping to one batch, not all stale rows.
            `SELECT path FROM (
               SELECT path, seen_at FROM (SELECT path, seen_at FROM rows
                 WHERE seen_at < ?1 AND path NOT GLOB ?2 ORDER BY seen_at LIMIT ?3)
               UNION ALL
               SELECT path, seen_at FROM (SELECT path, seen_at FROM scope_cwds
                 WHERE seen_at < ?1 AND path NOT GLOB ?2 ORDER BY seen_at LIMIT ?3)
             ) GROUP BY path ORDER BY MIN(seen_at) LIMIT ?3`
          )
          .all(cutoff, excludeGlob, limit)
          .flatMap((row) => (typeof row.path === 'string' ? [row.path] : [])),
      []
    )
  }

  deleteSeenBefore(cutoff: number, glob: string): boolean {
    return this.run(
      (db) =>
        ['rows', 'scope_cwds']
          .map((table) =>
            Number(
              db.prepare(`DELETE FROM ${table} WHERE seen_at < ? AND path GLOB ?`).run(cutoff, glob)
                .changes
            )
          )
          .some((changes) => changes > 0),
      false
    )
  }

  markSeen(pathOrPaths: string | readonly string[], seenAt: number): void {
    this.mutatePaths(
      pathOrPaths,
      (t) => `UPDATE ${t} SET seen_at = ? WHERE path = ?`,
      (p) => [seenAt, p]
    )
  }

  private mutatePaths(
    pathOrPaths: string | readonly string[],
    sqlForTable: (table: 'rows' | 'scope_cwds') => string,
    params: (path: string) => (string | number)[]
  ): void {
    const paths = typeof pathOrPaths === 'string' ? [pathOrPaths] : pathOrPaths
    if (paths.length === 0) {
      return
    }
    this.run(
      (db) => {
        const stmts = (['rows', 'scope_cwds'] as const).map((t) => db.prepare(sqlForTable(t)))
        this.runTransaction(db, () => {
          for (const path of paths) {
            stmts.forEach((stmt) => stmt.run(...params(path)))
          }
        })
      },
      undefined,
      paths.length
    )
  }

  private runTransaction(db: SyncDatabase, body: () => void): void {
    db.exec('BEGIN IMMEDIATE')
    try {
      body()
      db.exec('COMMIT')
    } catch (error) {
      if (db.isTransaction) {
        db.exec('ROLLBACK')
      }
      throw error
    }
  }

  reclaimSpace(): void {
    this.run((db) => db.pragma('incremental_vacuum'), undefined)
  }

  get isOpen(): boolean {
    return this.db !== null
  }

  shrinkMemory(): void {
    if (this.db !== null) {
      this.idleShrink.schedule(() => this.db, 0)
    }
  }

  close(): void {
    this.idleShrink.clear()
    const db = this.db
    this.db = null
    try {
      db?.close()
    } catch {}
  }

  sql<T>(operation: (db: SyncDatabase) => T, fallback: T): T {
    return this.run(operation, fallback, 1)
  }
  // Failures return misses; rebuild corruption once, then disable the database if corruption recurs.
  private run<T>(operation: (db: SyncDatabase) => T, fallback: T, rowAttempts = 0): T {
    const db = this.db
    if (db === null) {
      return fallback
    }
    const trace = activeParseCacheTrace()
    const startedAt = trace ? performance.now() : 0
    try {
      return operation(db)
    } catch (error) {
      if (trace) {
        trace.errors++
        trace.firstError ??= error instanceof Error ? error : String(error)
      } else {
        traceUnscopedParseCacheError(error)
      }
      console.debug('[ai-vault] session parse cache database failed', error)
      if (isSqliteCorruption(error)) {
        this.close()
        if (!this.recovered) {
          this.recovered = true
          try {
            removeVersionedCacheDatabase(this.path)
            this.db = openDatabase(this.path)
          } catch (reopenError) {
            console.debug('[ai-vault] session parse cache database stays off', reopenError)
          }
        }
      }
      return fallback
    } finally {
      if (trace) {
        trace.operations++
        trace.rowAttempts += rowAttempts
        trace.sqliteMs += performance.now() - startedAt
      }
      if (this.db !== null) {
        this.idleShrink.schedule(() => this.db)
      }
    }
  }
}

function openDatabase(path: string): SyncDatabase {
  const db = openVersionedCacheDatabase(path, {
    version: SESSION_PARSE_CACHE_SCHEMA_VERSION,
    sql: `${SCHEMA_SQL}${ROWS_REPAIR_SQL}`,
    directoryMode: PRIVATE_DIRECTORY_MODE,
    pageSize: PAGE_SIZE,
    afterSchema: ensureSideTables
  })
  hardenSqliteDatabaseFiles(path)
  return db
}
