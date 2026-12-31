import { randomUUID } from 'node:crypto'
import { ensurePRWatchTables } from '../../../github/pr-watch/pr-watch-tables'
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync
} from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import Database from '../../../sqlite/sync-database'
import { hardenSqliteDatabaseFiles } from '../../../sqlite/harden-database-files'
import { JOURNAL_BUSY_TIMEOUT_MS } from './journal-database-saved-chats'
import {
  JOURNAL_SIZE_LIMIT_BYTES,
  journalPragmaNumber,
  type OpenJournalDatabase
} from './journal-database'
import {
  JOURNAL_LEGACY_CONVERTED_BY,
  journalDatabasePath,
  journalDomainDatabasePath,
  journalRunningOrcaVersion
} from './journal-host-database'
import { tryFoldJournalTextTails } from '../text-tail/journal-text-tail'
import { JOURNAL_DOMAIN_SCHEMA_VERSION, migrateJournalDomainSchema } from './journal-domain-schema'
import { importJournalDomainProfile } from './journal-domain-profile-import'
import { openJournalLegacySource } from './journal-legacy-source'
import {
  JOURNAL_LEGACY_REVISIONS_KEPT,
  reconcileJournalLegacySource
} from './journal-legacy-reconcile'
import { JOURNAL_LEGACY_SOURCE_RECEIPT } from './journal-legacy-source-receipt'
import { captureJournalLegacySourceReceipt } from './journal-legacy-source-capture'
import { JournalSqlWriteVolumeDatabase } from './journal-sql-write-volume-database'

const INITIALIZER_DIRECTORY = /^\.journal-domain-import-([1-9][0-9]*)-[A-Za-z0-9]{6}$/

/** Run once on the writer worker, before opening its steady-state writable connection. */
export async function initializeJournalDomainDatabase(stateDirectory: string): Promise<string> {
  const destination = journalDomainDatabasePath(stateDirectory)
  mkdirSync(stateDirectory, { recursive: true })
  try {
    removeAbandonedInitializers(stateDirectory)
  } catch (error) {
    console.warn('[agent-session-journal] removing an abandoned initializer failed', error)
  }
  if (existsSync(destination)) {
    absorbOlderOrcaWrites(stateDirectory, destination)
    return destination
  }
  removeStuckInitializerLink(stateDirectory, destination)
  refuseMissingLinkTarget(destination)
  const temporary = mkdtempSync(join(stateDirectory, `.journal-domain-import-${process.pid}-`))
  try {
    const filename = join(temporary, 'snapshot.db')
    const { db } = openJournalDomainDatabase(filename)
    const sourcePath = journalDatabasePath(stateDirectory)
    const sourceReceipt = captureJournalLegacySourceReceipt(sourcePath)
    try {
      if (existsSync(sourcePath)) {
        const source = openJournalLegacySource(sourcePath)
        try {
          importJournalDomainProfile(source, db)
        } finally {
          source.close()
        }
      }
      writeJournalInitMetaAndCheckpoint(db, sourceReceipt)
    } finally {
      db.close()
    }
    let published = true
    try {
      // Publish complete metadata without replacing another initializer's result.
      linkSync(filename, destination)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
        throw error
      }
      published = false
    }
    // Where hard links are emulated as symlinks, the link dangles once the temporary folder is removed.
    if (published && lstatSync(destination).isSymbolicLink()) {
      publishSnapshotCopy(filename, destination)
    }
    return destination
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}

// As many as Linux follows.
const MAX_LINK_HOPS = 40

/** Where a link leads. Its folder is resolved on disk, since `disk/..` is not here when `disk` is a link. */
function linkTarget(link: string): string {
  const written = readlinkSync(link)
  const path = isAbsolute(written) ? written : `${dirname(link)}${sep}${written}`
  try {
    return join(realpathSync.native(dirname(path)), basename(path))
  } catch {
    return resolve(dirname(link), written)
  }
}

/** SQLite would create an empty database where the link points, hiding every saved chat. */
function refuseMissingLinkTarget(destination: string): void {
  // Unlike existsSync, this throws for a target it may not read, which is not a missing one.
  if (statSync(destination, { throwIfNoEntry: false })) {
    return
  }
  // A link can lead to another link; name the file at the end, which is the one to restore.
  let target = destination
  for (
    let hops = 0;
    hops < MAX_LINK_HOPS && lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink();
    hops++
  ) {
    target = linkTarget(target)
  }
  if (target !== destination) {
    throw new Error(
      `the chat database ${destination} links to ${target}, which is missing; restore that file, or remove the link to start without the saved chats`
    )
  }
}

/** Replaces the symlink at `destination` with a complete copy of `snapshot`, never writing the final name directly. */
function publishSnapshotCopy(snapshot: string, destination: string): void {
  // Same folder, so the rename is atomic and stays on one filesystem.
  const staged = `${destination}.${process.pid}-${randomUUID()}.tmp`
  try {
    // A closed database leaves no WAL; a non-empty one holds rows a copy of the main file would miss.
    if (statSync(`${snapshot}-wal`, { throwIfNoEntry: false })?.size) {
      throw new Error('chat initialization left unfolded WAL; refusing a partial copy')
    }
    // COPYFILE_EXCL: never overwrite a file we did not just create.
    copyFileSync(snapshot, staged, constants.COPYFILE_EXCL)
    fsyncFile(staged)
    renameSync(staged, destination)
  } catch (error) {
    rmSync(staged, { force: true })
    throw error
  }
}

function fsyncFile(path: string): void {
  const fd = openSync(path, 'r+')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** Removes only a link an interrupted start left into its own, now missing, temporary folder. */
function removeStuckInitializerLink(stateDirectory: string, destination: string): void {
  if (
    statSync(destination, { throwIfNoEntry: false }) ||
    !lstatSync(destination, { throwIfNoEntry: false })?.isSymbolicLink()
  ) {
    return
  }
  const folder = dirname(resolve(dirname(destination), readlinkSync(destination)))
  if (
    dirname(folder) !== resolve(stateDirectory) ||
    !INITIALIZER_DIRECTORY.test(basename(folder)) ||
    lstatSync(folder, { throwIfNoEntry: false })
  ) {
    return
  }
  unlinkSync(destination)
  console.warn('[agent-session-journal] removed a chat database link left by an interrupted start')
}

/** Keep prepared statements in a child frame so they are unreachable before `db.close()` finalizes under Bun. */
function writeJournalInitMetaAndCheckpoint(
  db: ReturnType<typeof openJournalDomainDatabase>['db'],
  sourceReceipt: ReturnType<typeof captureJournalLegacySourceReceipt>
): void {
  const meta = db.prepare(
    'INSERT OR REPLACE INTO agent_session_store_meta (key, value) VALUES (?, ?)'
  )
  meta.run(JOURNAL_LEGACY_SOURCE_RECEIPT, JSON.stringify(sourceReceipt))
  meta.run(JOURNAL_LEGACY_REVISIONS_KEPT, '1')
  // An unknown version is no later than any, and waits for a launch that knows its own.
  meta.run(JOURNAL_LEGACY_CONVERTED_BY, journalRunningOrcaVersion() ?? 'unknown')
  const checkpoint = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
  if (checkpoint?.busy !== 0 || checkpoint.log !== checkpoint.checkpointed) {
    throw new Error('chat initialization could not fold its private WAL')
  }
}

/** Best effort: a failure leaves the original unabsorbed for the next launch, never blocks chats. */
function absorbOlderOrcaWrites(stateDirectory: string, destination: string): void {
  try {
    const { db, readOnly } = openJournalDomainDatabase(destination)
    try {
      if (!readOnly) {
        reconcileJournalLegacySource(stateDirectory, db)
      }
    } finally {
      db.close()
    }
  } catch (error) {
    console.warn('[agent-session-journal] reading chats an older Orca saved failed', error)
  }
}

/** Only recognized dead-PID initializers are ours to discard; live and unknown owners stay. */
function removeAbandonedInitializers(directory: string): void {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const match = INITIALIZER_DIRECTORY.exec(entry.name)
    if (!entry.isDirectory() || !match) {
      continue
    }
    const pid = Number(match[1])
    if (!Number.isSafeInteger(pid) || pid > 2147483647) {
      continue
    }
    try {
      process.kill(pid, 0)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ESRCH') {
        rmSync(join(directory, entry.name), { recursive: true, force: true })
      }
    }
  }
}

export function openJournalDomainDatabase(
  filename: string,
  measureWriteVolume = false
): OpenJournalDatabase {
  refuseMissingLinkTarget(filename)
  const db =
    measureWriteVolume === true
      ? new JournalSqlWriteVolumeDatabase(filename, { timeout: JOURNAL_BUSY_TIMEOUT_MS })
      : new Database(filename, { timeout: JOURNAL_BUSY_TIMEOUT_MS })
  let transferred = false
  try {
    const stored = journalPragmaNumber(db, 'user_version')
    if (stored > JOURNAL_DOMAIN_SCHEMA_VERSION) {
      db.close()
      transferred = true
      return {
        db: new Database(filename, {
          readonly: true,
          fileMustExist: true,
          timeout: JOURNAL_BUSY_TIMEOUT_MS
        }),
        readOnly: true
      }
    }
    if (stored === 0) {
      db.pragma('auto_vacuum = INCREMENTAL')
    }
    db.pragma(`busy_timeout = ${JOURNAL_BUSY_TIMEOUT_MS}`)
    db.pragma('foreign_keys = ON')
    db.pragma('journal_mode = WAL')
    db.pragma('synchronous = NORMAL')
    db.pragma('checkpoint_fullfsync = ON')
    db.pragma(`journal_size_limit = ${JOURNAL_SIZE_LIMIT_BYTES}`)
    migrateJournalDomainSchema(db)
    // Before any chat opens or reader starts, so recovery settles the whole saved text.
    tryFoldJournalTextTails(db)
    ensurePRWatchTables(db)
    db.pragma('analysis_limit = 400')
    if (stored < JOURNAL_DOMAIN_SCHEMA_VERSION) {
      db.pragma('optimize = 0x10002')
    }
    hardenSqliteDatabaseFiles(filename)
    transferred = true
    return { db, readOnly: false }
  } finally {
    if (!transferred) {
      db.close()
    }
  }
}
