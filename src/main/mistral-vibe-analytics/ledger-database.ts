import {
  chmodSync,
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  type BigIntStats
} from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import {
  restrictWindowsDirectoryAsync,
  restrictWindowsFile
} from '../../shared/secure-storage/secure-path-windows-acl'
import SyncDatabase from '../sqlite/sync-database'
import { vibeUsageHash } from './live-usage-index'
import { RetryableVibeLedgerError } from './ledger-write-error'

export function vibeLedgerPath(userData: string, home: string) {
  const managed = join(userData, 'managed-data-accounts', 'mistral-vibe')
  const parts = relative(managed, resolve(home)).split(sep)
  if (
    parts.length === 2 &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(parts[0]) &&
    parts[1] === 'data'
  ) {
    return join(dirname(home), 'orca-usage', 'usage.sqlite')
  }
  const normalized = resolve(home)
  const key = vibeUsageHash(process.platform === 'win32' ? normalized.toLowerCase() : normalized)
  return join(userData, 'mistral-vibe-usage', `${key}.sqlite`)
}

function ledgerDirectory(userData: string, directory: string): BigIntStats {
  const info = lstatSync(directory, { bigint: true })
  if (
    !info.isDirectory() ||
    (process.getuid && Number(info.uid) !== process.getuid()) ||
    relative(realpathSync(userData), realpathSync(directory)) !==
      relative(resolve(userData), resolve(directory))
  ) {
    throw new Error('Invalid Mistral Vibe ledger directory')
  }
  return info
}

function ledgerFile(path: string): BigIntStats {
  const file = lstatSync(path, { bigint: true })
  if (
    !file.isFile() ||
    file.nlink !== 1n ||
    (process.getuid && Number(file.uid) !== process.getuid())
  ) {
    throw new Error('Invalid Mistral Vibe usage database')
  }
  return file
}

function requireSameEntry(before: BigIntStats, after: BigIntStats): void {
  if (
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.birthtimeNs !== after.birthtimeNs
  ) {
    throw new Error('Mistral Vibe ledger path changed during permission verification')
  }
}

/** Worker only. Managed-account removal also removes its private database directory. */
export async function openVibeLedger(
  userData: string,
  home: string,
  create: boolean,
  recovery = false
): Promise<SyncDatabase | null> {
  const primary = vibeLedgerPath(userData, home)
  const path = recovery ? `${primary}.recovery` : primary
  const directory = dirname(path)
  if (create) {
    try {
      mkdirSync(directory, { mode: 0o700 })
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
        throw error
      }
    }
  }
  try {
    const info = ledgerDirectory(userData, directory)
    if (process.platform === 'win32') {
      if (!(await restrictWindowsDirectoryAsync(directory))) {
        throw new RetryableVibeLedgerError('Could not restrict the Vibe ledger directory')
      }
      requireSameEntry(info, ledgerDirectory(userData, directory))
    } else if ((info.mode & 0o777n) !== 0o700n) {
      chmodSync(directory, 0o700)
    }
    if (create) {
      try {
        closeSync(openSync(path, 'wx', 0o600))
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
          throw error
        }
      }
    }
    const file = ledgerFile(path)
    if (process.platform === 'win32') {
      if (!(await restrictWindowsFile(path))) {
        throw new RetryableVibeLedgerError('Could not restrict the Vibe ledger database')
      }
      requireSameEntry(info, ledgerDirectory(userData, directory))
      requireSameEntry(file, ledgerFile(path))
    } else if ((file.mode & 0o777n) !== 0o600n) {
      chmodSync(path, 0o600)
    }
  } catch (error) {
    if (!create && isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
  const db = new SyncDatabase(path, { fileMustExist: true, timeout: 5000 })
  try {
    db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS events (
        event_key TEXT PRIMARY KEY, session_id TEXT NOT NULL, turn_id TEXT NOT NULL, body TEXT NOT NULL,
        token TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_session ON events(session_id);
      CREATE INDEX IF NOT EXISTS events_turn ON events(session_id,turn_id);
      CREATE TABLE IF NOT EXISTS legacy (
        path TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, session_id TEXT, body TEXT
      );
      CREATE INDEX IF NOT EXISTS legacy_session ON legacy(session_id);
      CREATE INDEX IF NOT EXISTS legacy_pending ON legacy(path) WHERE fingerprint='';
      CREATE INDEX IF NOT EXISTS legacy_retry ON legacy(fingerprint) WHERE fingerprint='retry';
      CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, revision TEXT NOT NULL, head TEXT, received_at REAL, legacy_head TEXT);
      CREATE TABLE IF NOT EXISTS legacy_buckets (prefix TEXT PRIMARY KEY, digest TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS legacy_refresh (
        id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, stamp TEXT NOT NULL,
        files INTEGER NOT NULL, remaining INTEGER NOT NULL, cursor TEXT NOT NULL, checked_at INTEGER NOT NULL
      );`)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

export function ledgerTransaction<T>(db: SyncDatabase, operation: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const value = operation()
    db.exec('COMMIT')
    return value
  } catch (error) {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
    throw error
  }
}
