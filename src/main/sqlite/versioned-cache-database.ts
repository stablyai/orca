import { mkdirSync, rmSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import SyncDatabase from './sync-database'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'

export type VersionedCacheDatabaseSchema = {
  version: number
  // Idempotent DDL, including `meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  // which holds the schema version.
  sql: string
  // Runs inside the same rebuild-on-corruption scope as the schema.
  afterSchema?: (db: SyncDatabase) => void
  // SQLite will not create the directory; this is its mode when this call does.
  directoryMode?: number
  // Applies only to a new file; rows near half a default page waste the other half.
  pageSize?: number
  // Main-thread callers pass a short wait so a locked file fails fast instead of freezing.
  busyTimeoutMs?: number
  // Main-thread callers pass 'fail-fast' so a rebuild blocked by a held file throws at once
  // (callers retry later) instead of sleeping through Windows unlock retries.
  removal?: CacheDatabaseRemoval
  // Throws when the file can't be removed yet (another thread still holds it).
  beforeRemove?: () => void
  // 0 when another thread checkpoints this connection's WAL; SQLite's default otherwise.
  walAutocheckpoint?: number
}

export type CacheDatabaseRemoval = 'retry' | 'fail-fast'

const preparedCacheDirs = new Set<string>()

export function prepareVersionedCacheDirectory(path: string, directoryMode?: number): void {
  if (path === ':memory:') {
    return
  }
  const dir = dirname(path)
  mkdirSync(dir, { recursive: true, mode: directoryMode })
  preparedCacheDirs.add(dir)
}

export function prepareVersionedCacheDirectoryAsync(path: string, directoryMode?: number): void {
  if (path === ':memory:') {
    return
  }
  const dir = dirname(path)
  if (preparedCacheDirs.has(dir)) {
    return
  }
  void mkdir(dir, { recursive: true, mode: directoryMode })
    .then(() => {
      preparedCacheDirs.add(dir)
    })
    .catch(() => {})
}

/** Rebuild unreadable/stale cache schemas: source files remain authoritative, so replacement costs only a rescan instead of stranding the feature. */
export function openVersionedCacheDatabase(
  path: string,
  schema: VersionedCacheDatabaseSchema
): SyncDatabase {
  try {
    const db = openExisting(path, schema)
    if (path !== ':memory:') {
      preparedCacheDirs.add(dirname(path))
    }
    return db
  } catch (error) {
    if (
      path !== ':memory:' &&
      error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'SQLITE_CANTOPEN'
    ) {
      const dir = dirname(path)
      preparedCacheDirs.delete(dir)
      mkdirSync(dir, { recursive: true, mode: schema.directoryMode })
      preparedCacheDirs.add(dir)
      return openExisting(path, schema)
    }
    if (!isUnusableDatabaseError(error)) {
      throw error
    }
    // One retry only: a second failure on a file we just created is not corruption.
    schema.beforeRemove?.()
    removeVersionedCacheDatabase(path, schema.removal)
    return openExisting(path, schema)
  }
}

function openExisting(path: string, schema: VersionedCacheDatabaseSchema): SyncDatabase {
  // Null closed handles so cleanup cannot mask the real failure with ERR_INVALID_STATE.
  let db: SyncDatabase | null = openWithPragmas(path, schema)
  try {
    if (isStaleSchema(db, schema.version)) {
      // Unlink stale caches; dropping multi-GB tables can exceed scanner readiness deadlines.
      db.close()
      db = null
      schema.beforeRemove?.()
      removeVersionedCacheDatabase(path, schema.removal)
      db = openWithPragmas(path, schema)
    }
    db.exec(schema.sql)
    schema.afterSchema?.(db)
    db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run(
      'schema_version',
      String(schema.version)
    )
    return db
  } catch (error) {
    db?.close()
    throw error
  }
}

// Torn pages may fail only at first query; match both SQLite code and message.
const UNUSABLE_DATABASE =
  /SQLITE_CORRUPT|SQLITE_NOTADB|file is not a database|database disk image is malformed/i

export function isUnusableDatabaseError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  const code = 'code' in error ? error.code : undefined
  return (
    (typeof code === 'string' && UNUSABLE_DATABASE.test(code)) ||
    UNUSABLE_DATABASE.test(error.message)
  )
}

function openWithPragmas(
  path: string,
  {
    pageSize,
    busyTimeoutMs = 5000,
    walAutocheckpoint
  }: Pick<VersionedCacheDatabaseSchema, 'pageSize' | 'busyTimeoutMs' | 'walAutocheckpoint'>
): SyncDatabase {
  const db = new SyncDatabase(path)
  try {
    // Set busy timeout before WAL pragmas so another process's lock can clear.
    db.pragma(`busy_timeout = ${Math.max(0, Math.trunc(busyTimeoutMs))}`)
    if (pageSize !== undefined) {
      db.pragma(`page_size = ${pageSize}`)
    }
    // Enable incremental vacuum before tables exist so purges can return pages in bounded steps.
    db.pragma('auto_vacuum = INCREMENTAL')
    // WAL readers see committed state while writers publish atomically.
    db.pragma('journal_mode = WAL')
    const autoCheckpoint =
      walAutocheckpoint === undefined ? '' : ` PRAGMA wal_autocheckpoint = ${walAutocheckpoint};`
    db.exec(`PRAGMA synchronous = NORMAL; PRAGMA journal_size_limit = 8388608;${autoCheckpoint}`)
    return db
  } catch (error) {
    db?.close()
    throw error
  }
}

export function removeVersionedCacheDatabase(
  path: string,
  removal: CacheDatabaseRemoval = 'retry'
): void {
  if (path === ':memory:') {
    return
  }
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    if (removal === 'fail-fast') {
      rmSync(`${path}${suffix}`, { recursive: true, force: true })
    } else {
      removeTreeSync(`${path}${suffix}`)
    }
  }
}

/** No meta table is a fresh database; missing/unparseable version rows in existing meta indicate stale data and must rebuild rather than seed over it. */
function isStaleSchema(db: SyncDatabase, version: number): boolean {
  const table = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'")
    .get()
  if (!table) {
    return false
  }
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()
  return (typeof row?.value === 'string' ? Number(row.value) : Number.NaN) !== version
}
