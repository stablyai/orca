import type { backup, DatabaseSync } from 'node:sqlite'
import { hasNodeSqliteReaderApi } from './node-sqlite-reader-api'

const AGGREGATE_STAR = /\(\s*\*\s*\)/g
const PRAGMA_STATEMENT = /^\s*PRAGMA\b/i
const CACHEABLE_READ_ONLY_PRAGMA =
  /^\s*PRAGMA\s+(?:[A-Za-z_][A-Za-z0-9_]*\.)?(?:data_version|schema_version|user_version|freelist_count|page_count|journal_mode)\s*;?\s*$/i

// Reused wildcard rows can retain stale column names after DDL; mutating PRAGMAs are one-shot.
export function isStatementCacheable(sql: string): boolean {
  if (PRAGMA_STATEMENT.test(sql)) {
    return CACHEABLE_READ_ONLY_PRAGMA.test(sql)
  }
  return !sql.replace(AGGREGATE_STAR, '').includes('*')
}

export function loadNodeSqlite(): unknown {
  return typeof process.getBuiltinModule === 'function'
    ? process.getBuiltinModule('node:sqlite')
    : undefined
}

function hasFunctionProperty<K extends string>(
  value: unknown,
  key: K
): value is Record<K, (...args: never[]) => unknown> {
  return (
    typeof value === 'object' && value !== null && typeof Reflect.get(value, key) === 'function'
  )
}

function hasDatabaseSync(value: unknown): value is { DatabaseSync: typeof DatabaseSync } {
  return hasFunctionProperty(value, 'DatabaseSync')
}

// Node 18 SSH companions import this module without opening SQLite.
export function loadDatabaseSync(): typeof DatabaseSync {
  const sqlite = loadNodeSqlite()
  if (!hasDatabaseSync(sqlite)) {
    throw new Error('node:sqlite is unavailable in this Node.js runtime')
  }
  return sqlite.DatabaseSync
}

export function hasBackup(value: unknown): value is { backup: typeof backup } {
  return hasFunctionProperty(value, 'backup')
}

export function isSqliteAvailable(): boolean {
  try {
    return hasNodeSqliteReaderApi(loadNodeSqlite())
  } catch {
    return false
  }
}

type BunGcHost = { gc: (sync?: boolean) => void }

function hasBunGcHost(value: unknown): value is { Bun: BunGcHost } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'Bun' in value &&
    hasFunctionProperty(value.Bun, 'gc')
  )
}

export function runBunSyncGc(): void {
  const root: unknown = globalThis
  if (hasBunGcHost(root)) {
    root.Bun.gc(true)
  }
}
