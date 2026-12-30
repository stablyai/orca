import process from 'node:process'
import type { DatabaseSync } from 'node:sqlite'
import { bunAotSqliteLibraryPath } from '../../../src/shared/runtime/bun-aot-sqlite-library'
import sqlitePin from '../native-build/macos/sqlite-macos.json'

type BunSqlite = { Database: { setCustomSQLite(path: string): boolean } }
type NodeSqlite = { DatabaseSync: typeof DatabaseSync }

function openMemoryDatabase(): DatabaseSync {
  // Static require avoids createRequire blocking Bun AOT --trim.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: node:sqlite is a Bun builtin.
  const { DatabaseSync } = require('node:sqlite') as NodeSqlite
  return new DatabaseSync(':memory:')
}

/**
 * Points this process at the bundled SQLite before any database opens. Throws when it is missing or
 * is not the pinned build, so the helper never starts and Orca uses Electron's SQLite instead.
 */
export function loadBundledSqlite(): void {
  if (process.platform !== 'darwin') {
    return
  }
  // Static require lets Bun AOT drop bun:sqlite off macOS without createRequire blocking --trim.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bun:sqlite is a Bun builtin.
  const { Database } = require('bun:sqlite') as BunSqlite
  Database.setCustomSQLite(bunAotSqliteLibraryPath(process.execPath))
  const db = openMemoryDatabase()
  try {
    const version = db.prepare('SELECT sqlite_version() AS version').get()?.version
    if (version !== sqlitePin.version) {
      throw new Error(`Loaded SQLite ${String(version)}, expected ${sqlitePin.version}`)
    }
  } finally {
    db.close()
  }
}

/** Runs the SQL features chats and search need, for build and packaging smoke tests. */
export function probeSqlite(): string {
  const db = openMemoryDatabase()
  try {
    db.exec("CREATE VIRTUAL TABLE probe USING fts5(content); INSERT INTO probe VALUES ('orca')")
    return JSON.stringify(
      db
        .prepare(
          `SELECT sqlite_version() AS version, octet_length('é') AS octets,
            (SELECT count(*) FROM jsonb_each('[1,2]')) AS jsonRows,
            (SELECT count(*) FROM probe WHERE probe MATCH 'orca') AS matches`
        )
        .get()
    )
  } finally {
    db.close()
  }
}
