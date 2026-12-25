// Forward-only migrations by `user_version`, plus a write floor: the lowest schema version that may
// still write the file (Chromium's sql::MetaTable "last compatible version"). A build that knows fewer
// steps than the file keeps writing when it is at or above the floor; a file with no floor needs its
// own version, as before floors existed.
import type SyncDatabase from './sync-database'

export type SqliteMigration = {
  sql: string
  /** Optional idempotent runner used by `migrateSqliteSchema` instead of `db.exec(sql)`. */
  apply?: (db: SyncDatabase) => void
  /** A build without this step must not write the file: a rename, drop, changed meaning or CHECK, a
   *  NOT NULL column without a default, or a column whose value writers must keep up. A nullable
   *  column, index, table or trigger older builds can ignore does not raise it. */
  raisesWriteFloor: boolean
}

/** current: this build's schema or an older one. newer: a newer build's, whose floor lets this one
 *  write rows but not change the schema. read-only: a newer build's this one must not write. */
export type SqliteSchemaAccess = 'current' | 'newer' | 'read-only'

/** Reads only, so stores that must not touch a newer file (WAL, auto_vacuum) can probe it first. */
export function sqliteSchemaAccess(db: SyncDatabase, knownVersion: number): SqliteSchemaAccess {
  const version = sqliteUserVersion(db)
  if (version <= knownVersion) {
    return 'current'
  }
  return knownVersion >= storedWriteFloor(db, version) ? 'newer' : 'read-only'
}

/** Records the floor; call inside the transaction that sets `user_version`. */
export function writeSqliteWriteFloor(db: SyncDatabase, floor: number): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_meta (
    key TEXT PRIMARY KEY,
    value INTEGER NOT NULL
  ) WITHOUT ROWID`)
  db.prepare(
    `INSERT INTO schema_meta (key, value) VALUES ('write_floor', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(floor)
}

/** The highest step among the first `version` that raises the floor. */
export function writeFloorAfter(migrations: readonly SqliteMigration[], version: number): number {
  for (let step = version; step > 0; step--) {
    if (migrations[step - 1]!.raisesWriteFloor) {
      return step
    }
  }
  return 0
}

/** Runs the steps a file lacks, each one transaction that also records the floor. */
export function migrateSqliteSchema(
  db: SyncDatabase,
  migrations: readonly SqliteMigration[]
): SqliteSchemaAccess {
  const access = sqliteSchemaAccess(db, migrations.length)
  if (access !== 'current') {
    return access
  }
  const version = sqliteUserVersion(db)
  // A file already at this build's version but written before its floor was recorded (an earlier
  // preview's): record the floor it has, so older builds that read floors can write it.
  if (version === migrations.length && version > 0) {
    const floor = writeFloorAfter(migrations, version)
    if (floor < storedWriteFloor(db, version)) {
      db.exec('BEGIN IMMEDIATE')
      try {
        writeSqliteWriteFloor(db, floor)
        db.exec('COMMIT')
      } catch (error) {
        if (db.isTransaction) {
          db.exec('ROLLBACK')
        }
        throw error
      }
    }
  }
  for (let step = version; step < migrations.length; step++) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const migration = migrations[step]!
      if (migration.apply) {
        migration.apply(db)
      } else {
        db.exec(migration.sql)
      }
      writeSqliteWriteFloor(db, writeFloorAfter(migrations, step + 1))
      db.exec(`PRAGMA user_version = ${step + 1}`)
      db.exec('COMMIT')
    } catch (error) {
      // SQLite may already have rolled back (SQLITE_FULL, IOERR); keep the step's own error.
      if (db.isTransaction) {
        db.exec('ROLLBACK')
      }
      throw error
    }
  }
  return 'current'
}

function sqliteUserVersion(db: SyncDatabase): number {
  return Number(db.pragma('user_version', { simple: true }) ?? 0)
}

function storedWriteFloor(db: SyncDatabase, version: number): number {
  const hasMeta = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'")
    .get()
  const floor = hasMeta
    ? db.prepare("SELECT value FROM schema_meta WHERE key = 'write_floor'").get()?.value
    : undefined
  return typeof floor === 'number' && Number.isInteger(floor) && floor >= 0 && floor <= version
    ? floor
    : version
}
