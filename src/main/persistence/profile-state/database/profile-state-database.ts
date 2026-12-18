import { withProfileStateWriteTransaction } from './profile-state-write-transaction'
import { ensureProfileStateDocumentPartsTables } from '../document-parts/profile-state-document-parts'
import { hasProfileStateAuthorityMarker } from './profile-state-authority-marker'
import Database from '../../../sqlite/sync-database'
import { migrateAutomationRunsStorage } from '../automation-runs/profile-state-automation-runs-migration'
import { hardenSqliteDatabaseFiles } from '../../../sqlite/harden-database-files'
import {
  createProfileStateTablesSql,
  PROFILE_STATE_DATABASE_SCHEMA_VERSION,
  PROFILE_STATE_META_PROFILE_ID
} from './profile-state-database-schema'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import '../../../../shared/orca-profiles/profile-state-storage-paths'
import { ProfileStateDatabaseOpenError } from './profile-state-database-errors'
import { profileStateWalFailureText } from '../startup/profile-state-startup-failure'
import {
  verifyEmptyProfileStateSchema,
  verifyProfileStateSchema
} from './profile-state-database-validation'

export const PROFILE_STATE_BUSY_TIMEOUT_MS = 5_000
type ProfileStateJournalMode = 'wal' | 'delete'

export type OpenProfileStateDatabase = {
  db: Database.Database
  readOnly: boolean
  profileId: string
  journalMode: ProfileStateJournalMode
}

export function openWritableProfileStateDatabase(
  databasePath: string,
  profileId: string
): OpenProfileStateDatabase {
  mkdirSync(dirname(databasePath), { recursive: true })
  const opened = openProfileStateDatabase(databasePath, profileId)
  if (opened.readOnly) {
    opened.db.close()
    throw new ProfileStateDatabaseOpenError(
      'newer-schema',
      'This profile requires a newer version of Orca'
    )
  }
  return opened
}

/** Validate schema before WAL/DDL setup so unknown or malformed databases remain untouched. */
export function openProfileStateDatabase(
  dbPath: string,
  profileId: string
): OpenProfileStateDatabase {
  if (profileId.length === 0) {
    throw new ProfileStateDatabaseOpenError('invalid-profile-id', 'Profile ID cannot be empty')
  }

  let probe: Database.Database
  try {
    probe = new Database(dbPath, {
      fileMustExist: hasProfileStateAuthorityMarker(dbPath),
      timeout: PROFILE_STATE_BUSY_TIMEOUT_MS
    })
  } catch (error) {
    throw toProfileStateOpenError(dbPath, `Unable to open profile state database: ${dbPath}`, error)
  }

  let transferred = false
  try {
    const storedVersion = profileStatePragmaNumber(probe, 'user_version')
    verifyProfileStateIntegrity(probe)
    if (storedVersion > PROFILE_STATE_DATABASE_SCHEMA_VERSION) {
      probe.close()
      transferred = true
      try {
        return {
          db: new Database(dbPath, {
            readonly: true,
            fileMustExist: true,
            timeout: PROFILE_STATE_BUSY_TIMEOUT_MS
          }),
          readOnly: true,
          profileId,
          journalMode: 'wal'
        }
      } catch (error) {
        throw new ProfileStateDatabaseOpenError(
          'unreadable',
          `Unable to open future profile state database read-only: ${dbPath}`,
          error
        )
      }
    }

    if (storedVersion > 0) {
      // Reject incomplete schemas before any pragma can change the header.
      verifyProfileStateSchema(probe, profileId, storedVersion)
    } else if (storedVersion === 0) {
      verifyEmptyProfileStateSchema(probe)
    } else {
      throw new Error(`Unsupported profile state database schema: ${storedVersion}`)
    }

    // journal_mode can change the header even without row writes; validate everything first.
    migrateProfileStateSchema(probe, storedVersion, profileId)
    const { journalMode } = configureProfileStatePragmas(probe)
    // Additive tables and indexes older v3 builds ignore (no schema bump); after busy_timeout is set.
    ensureProfileStateDocumentPartsTables(probe)
    hardenSqliteDatabaseFiles(dbPath)
    transferred = true
    return { db: probe, readOnly: false, profileId, journalMode }
  } catch (error) {
    if (error instanceof ProfileStateDatabaseOpenError) {
      throw error
    }
    throw toProfileStateOpenError(
      dbPath,
      `Unable to initialize profile state database: ${dbPath}`,
      error
    )
  } finally {
    if (!transferred) {
      probe.close()
    }
  }
}

export type OpenProfileStateDatabaseReadOnlyOptions = {
  verifyIntegrity?: boolean
}

/** No migrations or journal changes; GC must fail closed when an authoritative database cannot be read. */
export function openProfileStateDatabaseReadOnly(
  dbPath: string,
  profileId: string,
  { verifyIntegrity = true }: OpenProfileStateDatabaseReadOnlyOptions = {}
): OpenProfileStateDatabase {
  if (profileId.length === 0) {
    throw new ProfileStateDatabaseOpenError('invalid-profile-id', 'Profile ID cannot be empty')
  }
  if (!existsSync(dbPath)) {
    throw new ProfileStateDatabaseOpenError(
      'unreadable',
      `Profile state database does not exist: ${dbPath}`
    )
  }

  let db: Database.Database
  try {
    db = new Database(dbPath, {
      readonly: true,
      fileMustExist: true,
      timeout: PROFILE_STATE_BUSY_TIMEOUT_MS
    })
  } catch (error) {
    throw toProfileStateOpenError(
      dbPath,
      `Unable to open profile state database read-only: ${dbPath}`,
      error
    )
  }

  try {
    const storedVersion = profileStatePragmaNumber(db, 'user_version')
    if (verifyIntegrity || storedVersion > PROFILE_STATE_DATABASE_SCHEMA_VERSION) {
      verifyProfileStateIntegrity(db)
    }
    if (storedVersion > PROFILE_STATE_DATABASE_SCHEMA_VERSION) {
      throw new ProfileStateDatabaseOpenError(
        'newer-schema',
        `Profile state database schema is newer than this runtime: ${storedVersion}`
      )
    }
    if (storedVersion !== PROFILE_STATE_DATABASE_SCHEMA_VERSION) {
      throw new Error(`Unsupported profile state database schema: ${storedVersion}`)
    }
    verifyProfileStateSchema(db, profileId)
    return { db, readOnly: true, profileId, journalMode: 'wal' }
  } catch (error) {
    db.close()
    if (error instanceof ProfileStateDatabaseOpenError) {
      throw error
    }
    throw toProfileStateOpenError(dbPath, `Unable to read profile state database: ${dbPath}`, error)
  }
}

const WAL_SHM_CODES = new Set([15, 4618, 4874, 5130, 5386])

export function isSqliteWalShmUnsupportedError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  return (
    ('errcode' in error && typeof error.errcode === 'number' && WAL_SHM_CODES.has(error.errcode)) ||
    ('code' in error &&
      typeof error.code === 'string' &&
      /^SQLITE_(?:PROTOCOL|IOERR_SHM)/.test(error.code))
  )
}

export class ProfileStateWalSharedMemoryError extends ProfileStateDatabaseOpenError {
  readonly directory: string

  constructor(databaseFile: string, cause: unknown) {
    const directory = dirname(databaseFile)
    super('wal-shm-unsupported', profileStateWalFailureText(directory), cause)
    this.directory = directory
  }
}

function toProfileStateOpenError(
  dbPath: string,
  fallbackMessage: string,
  error: unknown
): ProfileStateDatabaseOpenError {
  if (isSqliteWalShmUnsupportedError(error)) {
    return new ProfileStateWalSharedMemoryError(dbPath, error)
  }
  return new ProfileStateDatabaseOpenError('unreadable', fallbackMessage, error)
}

export function profileStatePragmaNumber(db: Database.Database, name: string): number {
  return Number(db.pragma(name, { simple: true }) ?? 0)
}

function verifyProfileStateIntegrity(db: Database.Database): void {
  const result = db.pragma('quick_check', { simple: true })
  if (result !== 'ok') {
    throw new Error(`Profile state database integrity check failed: ${String(result)}`)
  }
}

let reportedWalFallback = false

/** WAL needs writable sidecars; a rollback journal keeps single-user profiles saving without -shm. */
export function configureProfileStatePragmas(db: Database.Database): {
  journalMode: ProfileStateJournalMode
} {
  for (const journalMode of ['wal', 'delete'] as const) {
    try {
      const actual = db.pragma(`journal_mode = ${journalMode.toUpperCase()}`, { simple: true })
      if (typeof actual === 'string' && actual.toLowerCase() === journalMode) {
        if (journalMode === 'delete' && !reportedWalFallback) {
          reportedWalFallback = true
          console.warn('[persistence] Profile state WAL is unavailable; using DELETE journal mode')
        }
        db.exec(
          journalMode === 'wal'
            ? `PRAGMA foreign_keys = ON;
               PRAGMA synchronous = FULL;
               PRAGMA checkpoint_fullfsync = ON;
               PRAGMA journal_size_limit = 8388608;`
            : `PRAGMA foreign_keys = ON;
               PRAGMA synchronous = FULL;`
        )
        return { journalMode }
      }
    } catch (error) {
      if (journalMode === 'delete') {
        throw error
      }
    }
  }
  throw new Error('Profile state database does not support WAL or DELETE journal mode')
}

function migrateProfileStateSchema(
  db: Database.Database,
  storedVersion: number,
  profileId: string
): void {
  if (storedVersion >= PROFILE_STATE_DATABASE_SCHEMA_VERSION) {
    return
  }

  if (storedVersion === 0) {
    // Enable incremental vacuum before tables exist so the writer worker can return free pages.
    db.pragma('auto_vacuum = INCREMENTAL')
  }

  return withProfileStateWriteTransaction(db, () => {
    db.exec(createProfileStateTablesSql())
    db.prepare('INSERT OR IGNORE INTO profile_state_meta (key, value) VALUES (?, ?)').run(
      PROFILE_STATE_META_PROFILE_ID,
      profileId
    )
    migrateAutomationRunsStorage(db, storedVersion)
    verifyProfileStateSchema(db, profileId)
    db.pragma(`user_version = ${PROFILE_STATE_DATABASE_SCHEMA_VERSION}`)
  })
}
