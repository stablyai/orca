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

declare const __ORCA_BUN_AOT__: boolean | undefined

export function loadNodeSqlite(): unknown {
  if (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
    // Static require lets Bun AOT resolve node:sqlite without the process.getBuiltinModule dynamic-import trim blocker.
    return require('node:sqlite')
  }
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

declare const Bun: { gc?: (sync?: boolean) => void } | undefined

export function runBunSyncGc(): void {
  // oxlint-disable-next-line unicorn/no-typeof-undefined -- Bun is an optional runtime global; direct access avoids tainting globalThis for Bun AOT --trim.
  if (typeof Bun !== 'undefined' && typeof Bun.gc === 'function') {
    Bun.gc(true)
  }
}
