import { existsSync } from 'node:fs'
import * as RowPlan from './keyed-json-row-plan'
export {
  parseKeyedJsonRows,
  type KeyedJsonRow,
  type KeyedJsonRowCacheOptions,
  type KeyedJsonRowLoad,
  type KeyedJsonRowStreamedLoad
} from './keyed-json-row-plan'
import SyncDatabase from '../sync-database'
import {
  openVersionedCacheDatabase,
  prepareVersionedCacheDirectoryAsync,
  removeVersionedCacheDatabase
} from '../versioned-cache-database'
import { hardenSqliteDatabaseFilesAsync } from '../harden-database-files'
import { classifyRowCacheFailure } from './row-cache-failure'
import { readLegacyJsonSource, removeLegacyJsonSource } from './legacy-json-source'
import { rowCacheWalCheckpoints } from './row-cache-wal-checkpoints'
import { SqliteIdleShrinkTimer } from './sqlite-idle-shrink-timer'

const DEFAULT_BUSY_TIMEOUT_MS = 25
const RECEIPT_KEY = 'legacy_import_receipt'
const SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rows(key TEXT PRIMARY KEY, seq INTEGER NOT NULL, value TEXT NOT NULL);`

/**
 * An ordered list of JSON values, one SQLite row each, so a save writes only the rows whose
 * value or position changed. Corruption rebuilds the file once; busy and unreadable files
 * throw from write(), and callers retry later.
 */
export class KeyedJsonRowCache {
  private db: SyncDatabase | null = null
  private stored = new Map<string, RowPlan.StoredRow>()
  private maxSeq = 0
  private dataVersion: unknown
  private closed = false
  private readonly busyTimeoutMs: number
  private readonly walCheckpoints: NonNullable<RowPlan.KeyedJsonRowCacheOptions['walCheckpoints']>
  private walRegistration: number | null = null
  private readonly idleShrink = new SqliteIdleShrinkTimer()
  // Set when checkpoints were handed back: the next operation reopens with SQLite's own.
  private reopen = false

  constructor(
    readonly path: string,
    private readonly options: RowPlan.KeyedJsonRowCacheOptions
  ) {
    this.busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS
    this.walCheckpoints = options.walCheckpoints ?? rowCacheWalCheckpoints
    prepareVersionedCacheDirectoryAsync(this.path, 0o700)
  }

  /**
   * Startup read of the rows and, when configured, the older build's file. That file is newer
   * than the rows unless the rows record importing exactly its bytes; `parse` returning null
   * rejects it. An imported or rejected file is removed here and never replaces the rows.
   */
  load<T>(parse: (text: string) => T | null, busyTimeoutMs?: number): RowPlan.KeyedJsonRowLoad<T> {
    const rows: RowPlan.KeyedJsonRow[] = []
    const loaded = this.loadStreamed(parse, (row) => rows.push(row), busyTimeoutMs, true)
    if (loaded.kind === 'unavailable') {
      return loaded
    }
    return loaded.kind === 'import'
      ? { ...loaded, rows }
      : { kind: 'rows', rows: loaded.rebuilt ? [] : rows }
  }

  loadStreamed<T>(
    parse: (text: string) => T | null,
    visitRow: (row: RowPlan.KeyedJsonRow) => void,
    busyTimeoutMs?: number,
    streamOnImport = false
  ): RowPlan.KeyedJsonRowStreamedLoad<T> {
    const legacyPath = this.options.legacyPath
    const source = legacyPath ? readLegacyJsonSource(legacyPath) : { kind: 'absent' as const }
    const parsed = source.kind === 'read' ? RowPlan.parseOrNull(parse, source.text) : null
    const snapshot = this.readStoredSnapshot(
      busyTimeoutMs ?? this.busyTimeoutMs,
      (receipt) =>
        RowPlan.shouldStreamSnapshotRows({ source, parsed, legacyPath, streamOnImport, receipt }),
      visitRow
    )
    return RowPlan.resolveStreamedRowLoad({
      source,
      parsed,
      legacyPath,
      snapshot,
      removeLegacy: removeLegacyJsonSource
    })
  }

  /** Hydration rejected an imported value after load(): remove its file, keep the rows. */
  discardLegacy(receipt: string): void {
    if (this.options.legacyPath) {
      removeLegacyJsonSource(this.options.legacyPath, receipt)
    }
  }

  /**
   * Saves `rows` in order. `importReceipt` records the older build's file these rows now hold,
   * in the same transaction, and removes that file once committed. Throws on failure (busy
   * included); the baseline is unchanged, so a retry is exact.
   */
  write(
    rows: readonly RowPlan.KeyedJsonRow[],
    options: { importReceipt?: string; busyTimeoutMs?: number } = {}
  ): void {
    this.save(() => rows, undefined, options)
  }

  close(): void {
    this.closed = true
    this.closeDatabase()
  }

  /** Addressed updates opt in; an uncertain baseline lazily reconciles the full owner. */
  patch(
    changes: ReadonlyMap<string, string | null>,
    fullRows: () => readonly RowPlan.KeyedJsonRow[],
    options: RowPlan.RowWriteOptions = {}
  ): void {
    this.save(fullRows, changes, options)
  }

  private save(
    fullRows: () => readonly RowPlan.KeyedJsonRow[],
    changes: ReadonlyMap<string, string | null> | undefined,
    options: RowPlan.RowWriteOptions
  ): void {
    const busyTimeoutMs = options.busyTimeoutMs ?? this.busyTimeoutMs
    try {
      this.withRebuild(() => this.commit(fullRows, changes, options, busyTimeoutMs))
    } finally {
      // Late teardown writes open and close their own handle.
      if (this.options.holdConnection === false || this.closed) {
        this.closeDatabase()
      } else if (this.db) {
        this.idleShrink.schedule(() => (this.closed ? null : this.db))
      }
    }
    if (options.importReceipt !== undefined && this.options.legacyPath) {
      removeLegacyJsonSource(this.options.legacyPath, options.importReceipt)
    }
  }

  private commit(
    fullRows: () => readonly RowPlan.KeyedJsonRow[],
    changes: ReadonlyMap<string, string | null> | undefined,
    options: RowPlan.RowWriteOptions,
    busyTimeoutMs: number
  ): void {
    this.idleShrink.clear()
    const db = this.database(busyTimeoutMs)
    db.pragma(`busy_timeout = ${busyTimeoutMs}`)
    db.exec('BEGIN IMMEDIATE')
    try {
      const baselineValid = db.pragma('data_version', { simple: true }) === this.dataVersion
      if (!baselineValid) {
        this.readBaseline(db)
      }
      const plan =
        changes && baselineValid && options.importReceipt === undefined
          ? RowPlan.planRowPatch(this.stored, this.maxSeq, changes, options.reinsertKeys)
          : RowPlan.planFullRows(this.stored, this.maxSeq, fullRows())
      const upsert = db.prepare(
        `INSERT INTO rows(key, seq, value) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET seq = excluded.seq, value = excluded.value`
      )
      const remove = db.prepare('DELETE FROM rows WHERE key = ?')
      for (const [key, row] of plan.changes) {
        if (row) {
          upsert.run(key, row.seq, row.json)
        } else {
          remove.run(key)
        }
      }
      if (options.importReceipt !== undefined) {
        db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run(
          RECEIPT_KEY,
          options.importReceipt
        )
      }
      // Sample under the write lock; publish the planned baseline only after COMMIT.
      const version = db.pragma('data_version', { simple: true })
      db.exec('COMMIT')
      if (this.walRegistration !== null) {
        this.walCheckpoints.request(this.walRegistration)
      }
      this.stored = RowPlan.applyRowWritePlan(this.stored, plan)
      this.maxSeq = plan.maxSeq
      this.dataVersion = version
    } catch (error) {
      if (db.isTransaction) {
        try {
          db.exec('ROLLBACK')
        } catch {
          // Best-effort rollback before surfacing the write error.
        }
      }
      // A failed COMMIT may have landed without changing this connection's data_version.
      this.dataVersion = undefined
      throw error
    }
  }

  /**
   * Call inside a transaction: the version is sampled with the rows of the same snapshot, and
   * all three are published together, so a failed read never vouches for an older baseline.
   */
  private readBaseline(db: SyncDatabase): void {
    this.dataVersion = undefined
    const version = db.pragma('data_version', { simple: true })
    const stored = new Map<string, RowPlan.StoredRow>()
    const maxSeq = forEachStoredRow(db, (key, seq, json) =>
      stored.set(key, { seq, hash: RowPlan.hashKeyedJsonRow(json) })
    )
    this.stored = stored
    this.maxSeq = maxSeq
    this.dataVersion = version
  }

  /** A damaged page can surface on any statement; rebuild once and redo the operation. */
  private withRebuild<T>(operation: () => T): T {
    try {
      return operation()
    } catch (error) {
      if (classifyRowCacheFailure(error) !== 'corrupt') {
        throw error
      }
      this.walCheckpoints.assertRemovable(this.path)
      this.closeDatabase()
      // Fail fast: a file held open elsewhere (Windows) throws, and the caller retries later.
      removeVersionedCacheDatabase(this.path, 'fail-fast')
      return operation()
    }
  }

  private database(busyTimeoutMs: number): SyncDatabase {
    if (this.reopen) {
      // Closing can checkpoint; each cache pays that on its own next operation, not all at once.
      this.reopen = false
      this.closeDatabase()
    }
    if (this.db) {
      return this.db
    }
    const offMain = this.walCheckpoints.available(this.path)
    const db = openVersionedCacheDatabase(this.path, {
      version: this.options.schemaVersion,
      // The caller's budget covers opening too: schema setup writes, so it can meet the lock.
      busyTimeoutMs,
      removal: 'fail-fast',
      beforeRemove: () => this.walCheckpoints.assertRemovable(this.path),
      // Rows can hold prompts, PR titles and notification ids; keep them user-only.
      directoryMode: 0o700,
      sql: SCHEMA_SQL,
      walAutocheckpoint: offMain ? 0 : undefined
    })
    this.db = db
    this.walRegistration = this.walCheckpoints.attach(this.path, () => (this.reopen = true))
    void hardenSqliteDatabaseFilesAsync(this.path)
    // A fresh connection cannot vouch for a baseline read through an earlier one.
    this.dataVersion = undefined
    this.stored = new Map()
    this.maxSeq = 0
    return db
  }

  private closeDatabase(): void {
    this.idleShrink.clear()
    this.walCheckpoints.detach(this.walRegistration)
    this.walRegistration = null
    try {
      this.db?.close()
    } catch {
      // Closing a failed handle must not mask the original error.
    }
    this.db = null
    this.dataVersion = undefined
    this.stored = new Map()
    this.maxSeq = 0
  }

  private readStoredSnapshot(
    busyTimeoutMs: number,
    shouldStreamRows: (receipt: unknown) => boolean,
    visitRow: (row: RowPlan.KeyedJsonRow) => void
  ): { kind: 'rows'; receipt: unknown; rebuilt?: true } | { kind: 'unavailable'; error: unknown } {
    if (!existsSync(this.path)) {
      return { kind: 'rows', receipt: undefined }
    }
    let db: SyncDatabase | null = null
    try {
      db = new SyncDatabase(this.path, { readonly: true, fileMustExist: true })
      db.pragma(`busy_timeout = ${busyTimeoutMs}`)
      db.exec('BEGIN')
      try {
        const tables = db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('meta', 'rows')"
          )
          .all()
        const version =
          tables.length === 2
            ? db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()
            : undefined
        if (version?.value !== String(this.options.schemaVersion)) {
          return { kind: 'rows', receipt: undefined }
        }
        const receipt = db.prepare('SELECT value FROM meta WHERE key = ?').get(RECEIPT_KEY)?.value
        if (shouldStreamRows(receipt)) {
          forEachStoredRow(db, (key, _seq, json) => visitRow({ key, json }))
        }
        return { kind: 'rows', receipt }
      } finally {
        if (db.isTransaction) {
          db.exec('ROLLBACK')
        }
      }
    } catch (error) {
      if (classifyRowCacheFailure(error) !== 'corrupt') {
        return { kind: 'unavailable', error }
      }
      db?.close()
      db = null
      try {
        this.walCheckpoints.assertRemovable(this.path)
        removeVersionedCacheDatabase(this.path, 'fail-fast')
      } catch (removeError) {
        return { kind: 'unavailable', error: removeError }
      }
      return { kind: 'rows', receipt: undefined, rebuilt: true }
    } finally {
      db?.close()
    }
  }
}

function forEachStoredRow(
  db: SyncDatabase,
  visit: (key: string, seq: number, json: string) => void
): number {
  let maxSeq = 0
  for (const { key, seq, value } of db
    .prepare('SELECT key, seq, value FROM rows ORDER BY seq')
    .iterate()) {
    if (typeof key === 'string' && typeof seq === 'number' && typeof value === 'string') {
      visit(key, seq, value)
      maxSeq = Math.max(maxSeq, seq)
    }
  }
  return maxSeq
}
