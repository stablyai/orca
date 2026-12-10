import { lstat, open } from 'node:fs/promises'
import { dirname } from 'node:path'
import { isSafeOwnedDirectory } from '../../shared/secure-storage/owned-private-directory'
import { isTransientSqliteContention } from '../sqlite/sqlite-read-failure'
import SyncDatabase, { isSqliteAvailable } from '../sqlite/sync-database'
import { ensureHeavyCommandDirectory, type HeavyCommandPaths } from './heavy-command-paths'
import { HeavyCommandNotReadyError } from './heavy-command-worker-protocol'

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS heavy_command_jobs (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    owner_pid INTEGER NOT NULL,
    owner_started_at REAL,
    owner_marker TEXT,
    process_pid INTEGER,
    process_marker TEXT,
    kind TEXT NOT NULL,
    label TEXT NOT NULL,
    cwd TEXT NOT NULL,
    agent_session_id TEXT,
    terminal_handle TEXT,
    queued_at REAL NOT NULL,
    started_at REAL,
    state TEXT NOT NULL CHECK(state IN ('queued', 'starting', 'running', 'bypassed')),
    lease_token TEXT NOT NULL,
    updated_at REAL NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS heavy_command_state_sequence ON heavy_command_jobs(state, sequence);
  CREATE TABLE IF NOT EXISTS heavy_command_policy (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    payload TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS heavy_command_pressure (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    payload TEXT,
    claim TEXT,
    claim_deadline REAL NOT NULL DEFAULT 0
  ) STRICT;
  INSERT OR IGNORE INTO heavy_command_pressure(id) VALUES (1);
`

async function ensureDatabaseFile(path: string, create: boolean): Promise<void> {
  if (create) {
    try {
      const file = await open(path, 'ax', 0o600)
      await file.close()
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') {
        throw error
      }
    }
  }
  const entry = await lstat(path)
  if (
    !entry.isFile() ||
    entry.isSymbolicLink() ||
    (process.getuid && entry.uid !== process.getuid())
  ) {
    throw new Error('The host command queue database is not an owned regular file')
  }
}

async function retryContention(work: () => void, signal?: AbortSignal): Promise<void> {
  const deadline = Date.now() + 2_000
  for (;;) {
    signal?.throwIfAborted()
    try {
      work()
      return
    } catch (error) {
      if (!isTransientSqliteContention(error) || Date.now() >= deadline) {
        throw error
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 25))
    }
  }
}

export class HeavyCommandDatabase {
  private writeTail = Promise.resolve()

  private constructor(readonly connection: SyncDatabase) {}

  static async open(paths: HeavyCommandPaths, signal?: AbortSignal): Promise<HeavyCommandDatabase> {
    if (!isSqliteAvailable()) {
      throw new Error('This host needs an updated Orca runtime to queue heavy commands')
    }
    const host = paths.policy !== null
    if (host && process.platform !== 'win32') {
      await ensureHeavyCommandDirectory(dirname(paths.directory))
    }
    try {
      if (host) {
        await ensureHeavyCommandDirectory(paths.directory)
      } else if (!isSafeOwnedDirectory(await lstat(paths.directory))) {
        throw new Error('The host command queue directory is not private')
      }
      await ensureDatabaseFile(paths.database, host)
    } catch (error) {
      if (!host && error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        throw new HeavyCommandNotReadyError('Waiting for the host to initialize its command queue')
      }
      throw error
    }
    const db = new SyncDatabase(paths.database, { timeout: 0 })
    try {
      await retryContention(() => {
        const version = db.pragma('user_version', { simple: true })
        if (!host && (version === 0 || version === 1)) {
          throw new HeavyCommandNotReadyError('Waiting for the host to migrate its command queue')
        }
        if (version !== 2 && !(host && (version === 0 || version === 1))) {
          throw new Error('The shared command queue needs a newer Orca runtime')
        }
        db.exec(
          'PRAGMA synchronous = NORMAL; PRAGMA cache_size = -256; PRAGMA wal_autocheckpoint = 64;'
        )
        if (host) {
          db.exec('PRAGMA journal_mode = WAL;')
          db.exec('BEGIN IMMEDIATE')
          try {
            db.exec(SCHEMA)
            const columns = db.prepare('PRAGMA table_info(heavy_command_jobs)').all()
            if (!columns.some((column) => column.name === 'process_marker')) {
              db.exec('ALTER TABLE heavy_command_jobs ADD COLUMN process_marker TEXT')
            }
            db.exec('PRAGMA user_version = 2')
            db.exec('COMMIT')
          } catch (error) {
            db.exec('ROLLBACK')
            throw error
          }
        }
      }, signal)
      return new HeavyCommandDatabase(db)
    } catch (error) {
      db.close()
      throw error
    }
  }

  async write<T>(work: (db: SyncDatabase) => T | Promise<T>, signal?: AbortSignal): Promise<T> {
    let release = (): void => {}
    const previous = this.writeTail
    this.writeTail = new Promise<void>((resolve) => {
      release = resolve
    })
    await previous
    try {
      await retryContention(() => this.connection.exec('BEGIN IMMEDIATE'), signal)
      try {
        const result = await work(this.connection)
        this.connection.exec('COMMIT')
        return result
      } catch (error) {
        this.connection.exec('ROLLBACK')
        throw error
      }
    } finally {
      release()
    }
  }

  close(): void {
    this.connection.close()
  }
}
