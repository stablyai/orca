// Forward-only migrations by `user_version`, plus a write floor: the lowest schema version that may
// still write the file (Chromium's sql::MetaTable "last compatible version"). A build that knows fewer
// steps than the file keeps writing when it is at or above the floor; a file with no floor needs its
// own version, as before floors existed.
import type SyncDatabase from './sync-database'

export type SqliteMigration = {
  sql: string
  /** A build without this step must not write the file: a rename, drop, changed meaning or CHECK, or a
   *  NOT NULL column without a default. A nullable column, index, table or trigger older builds can
   *  ignore does not raise it. */
  raisesWriteFloor: boolean
}

/** current: this build's schema. newer: a newer build's, whose floor lets this one write rows but not
 *  change the schema. read-only: a newer build's this one must not write. */
export type SqliteSchemaAccess = 'current' | 'newer' | 'read-only'

const META_SQL = `CREATE TABLE IF NOT EXISTS schema_meta (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL
) WITHOUT ROWID`

/** Runs the steps a file lacks, each one transaction that also records the floor. */
export function migrateSqliteSchema(
  db: SyncDatabase,
  migrations: readonly SqliteMigration[]
): SqliteSchemaAccess {
  const version = Number(db.pragma('user_version', { simple: true }) ?? 0)
  if (version > migrations.length) {
    return migrations.length >= storedWriteFloor(db, version) ? 'newer' : 'read-only'
  }
  for (let step = version; step < migrations.length; step++) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(migrations[step]!.sql)
      db.exec(META_SQL)
      db.prepare(
        `INSERT INTO schema_meta (key, value) VALUES ('write_floor', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      ).run(writeFloorAfter(migrations, step + 1))
      db.exec(`PRAGMA user_version = ${step + 1}`)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  return 'current'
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
