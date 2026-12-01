import {
  accessSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  fsyncSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
  unlinkSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/** Minimum free disk headroom required relative to current live DB + WAL bytes. */
export const JOURNAL_VACUUM_COMPACTION_FREE_RATIO = 1.25

const COMPACT_FILE_PATTERN = /^\.journal-domain-compact-([1-9][0-9]*)\.db(?:-wal|-shm|-journal)?$/
const MAX_VALID_PID = 2_147_483_647

export type JournalVacuumDiskSpaceCheck =
  | { ok: true; currentDbBytes: number; requiredBytes: number; freeBytes: number }
  | {
      ok: false
      directory: string
      currentDbBytes: number
      requiredBytes: number
      freeBytes: number
    }

export type JournalVacuumFileSwapHooks = {
  platform?: NodeJS.Platform
  rename?: (from: string, to: string) => void
  unlink?: (path: string) => void
  onAfterWindowsBackup?: (bakPath: string, compactPath: string, dbPath: string) => void
}

/** True only when the OS confirms no process holds `pid`; live or EPERM owners stay untouched. */
export function isProcessDead(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > MAX_VALID_PID) {
    return false
  }
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ESRCH'
  }
}

export function journalDomainCompactionTempPath(dbPath: string, pid = process.pid): string {
  return join(dirname(dbPath), `.journal-domain-compact-${pid}.db`)
}

export function journalDomainCompactionBackupPath(dbPath: string): string {
  return `${dbPath}.bak`
}

export function removeDatabaseWithSidecars(path: string): void {
  for (const suffix of ['', '-wal', '-shm', '-journal'] as const) {
    rmSync(`${path}${suffix}`, { force: true })
  }
}

function unlinkIfPresent(path: string, unlink: (target: string) => void = unlinkSync): void {
  try {
    unlink(path)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      throw error
    }
  }
}

export function fsyncFile(path: string): void {
  let fd: number | undefined
  try {
    fd = openSync(path, 'r+')
    fsyncSync(fd)
  } finally {
    if (fd !== undefined) {
      closeSync(fd)
    }
  }
}

export function fsyncDirectory(directory: string, platform = process.platform): void {
  if (platform === 'win32') {
    return
  }
  let fd: number | undefined
  try {
    fd = openSync(directory, 'r')
    fsyncSync(fd)
  } catch (error) {
    // Some network/virtual filesystems reject directory fsync with EINVAL/EPERM/EBADF.
    const code = error instanceof Error && 'code' in error ? String(error.code) : ''
    if (code !== 'EINVAL' && code !== 'EPERM' && code !== 'EBADF' && code !== 'EROFS') {
      throw error
    }
  } finally {
    if (fd !== undefined) {
      closeSync(fd)
    }
  }
}

function resolveSqliteTempDirectory(platform = process.platform): string {
  if (platform === 'win32') {
    return tmpdir()
  }
  const candidates = [process.env.SQLITE_TMPDIR, process.env.TMPDIR, '/var/tmp', '/usr/tmp', '/tmp']
  for (const candidate of candidates) {
    if (!candidate) {
      continue
    }
    try {
      if (!statSync(candidate).isDirectory()) {
        continue
      }
      accessSync(candidate, fsConstants.W_OK | fsConstants.X_OK)
      return candidate
    } catch {
      continue
    }
  }
  return tmpdir()
}

/** Removes `.journal-domain-compact-<deadPid>.db` (and sidecars) left by crashed compaction runs. */
export function removeAbandonedCompactionFiles(
  directory: string,
  options: { includeCurrentPid?: boolean; currentPid?: number } = {}
): void {
  const currentPid = options.currentPid ?? process.pid
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile()) {
      continue
    }
    const match = COMPACT_FILE_PATTERN.exec(entry.name)
    if (!match) {
      continue
    }
    const pid = Number(match[1])
    if ((options.includeCurrentPid && pid === currentPid) || isProcessDead(pid)) {
      rmSync(join(directory, entry.name), { force: true })
    }
  }
}

/**
 * Restores a Windows `.bak` database if a crash interrupted the two-step swap, then best-effort
 * cleans any leftover `.bak` (when the live DB is present and non-empty) and dead-PID temp files.
 */
export function recoverInterruptedVacuumCompaction(
  dbPath: string,
  options: {
    platform?: NodeJS.Platform
    rename?: (from: string, to: string) => void
    verifyBeforeRemovingBackup?: (dbPath: string) => boolean
  } = {}
): void {
  const dbDir = dirname(dbPath)
  const platform = options.platform ?? process.platform
  const rename = options.rename ?? renameSync
  const bakPath = journalDomainCompactionBackupPath(dbPath)
  const dbExists = existsSync(dbPath)
  const bakExists = existsSync(bakPath)

  if (!dbExists && bakExists) {
    // Must not swallow restore errors: falling through would initialize an empty DB over user data.
    rename(bakPath, dbPath)
    fsyncDirectory(dbDir, platform)
    console.warn('[agent-session-journal] restored journal database from interrupted swap backup')
  } else if (dbExists && bakExists) {
    try {
      if (
        statSync(dbPath).size > 0 &&
        (!options.verifyBeforeRemovingBackup || options.verifyBeforeRemovingBackup(dbPath))
      ) {
        rmSync(bakPath, { force: true })
      }
    } catch (error) {
      console.warn('[agent-session-journal] removing leftover swap backup failed', error)
    }
  }

  try {
    removeAbandonedCompactionFiles(dbDir)
  } catch (error) {
    console.warn('[agent-session-journal] removing abandoned compaction files failed', error)
  }
}

/** Verifies `stateDirectory` (and temp dir if on a different filesystem) has >= 1.25x DB size free. */
export function checkJournalVacuumDiskSpace(
  dbPath: string,
  stateDirectory: string,
  options: {
    platform?: NodeJS.Platform
    statfs?: (path: string) => { bavail: number | bigint; bsize: number | bigint }
    stat?: (path: string) => { size: number; dev: number }
    tempDirectory?: string
  } = {}
): JournalVacuumDiskSpaceCheck {
  const stat = options.stat ?? ((path: string) => statSync(path))
  const statfs = options.statfs ?? ((path: string) => statfsSync(path))
  const dbSize = stat(dbPath).size
  const walPath = `${dbPath}-wal`
  let walSize = 0
  if (existsSync(walPath)) {
    try {
      walSize = stat(walPath).size
    } catch {
      walSize = 0
    }
  }
  const currentDbBytes = dbSize + walSize
  const requiredBytes = Math.ceil(currentDbBytes * JOURNAL_VACUUM_COMPACTION_FREE_RATIO)
  const dbFs = statfs(stateDirectory)
  const dbFreeBytes = Number(dbFs.bavail) * Number(dbFs.bsize)
  if (dbFreeBytes < requiredBytes) {
    return {
      ok: false,
      directory: stateDirectory,
      currentDbBytes,
      requiredBytes,
      freeBytes: dbFreeBytes
    }
  }

  const tempDirectory = options.tempDirectory ?? resolveSqliteTempDirectory(options.platform)
  let separateTempDevice = false
  try {
    separateTempDevice = stat(tempDirectory).dev !== stat(stateDirectory).dev
  } catch {
    // If temp directory cannot be statted, do not falsely block same-volume VACUUM INTO.
  }
  if (separateTempDevice) {
    // Once a distinct volume is established, statfs failure must fail closed rather than bypass headroom.
    const tempFs = statfs(tempDirectory)
    const tempFreeBytes = Number(tempFs.bavail) * Number(tempFs.bsize)
    if (tempFreeBytes < requiredBytes) {
      return {
        ok: false,
        directory: tempDirectory,
        currentDbBytes,
        requiredBytes,
        freeBytes: tempFreeBytes
      }
    }
  }

  return { ok: true, currentDbBytes, requiredBytes, freeBytes: dbFreeBytes }
}

function assertWalEmptyBeforeUnlink(dbPath: string): void {
  const walPath = `${dbPath}-wal`
  if (!existsSync(walPath)) {
    return
  }
  const size = statSync(walPath).size
  if (size !== 0) {
    throw new Error(`refusing to swap journal while uncheckpointed WAL has ${size} bytes`)
  }
}

export function swapCompactedJournalFile(
  compactPath: string,
  dbPath: string,
  dbDir: string,
  hooks: JournalVacuumFileSwapHooks
): void {
  const platform = hooks.platform ?? process.platform
  const rename = hooks.rename ?? renameSync
  const unlink = hooks.unlink ?? unlinkSync

  assertWalEmptyBeforeUnlink(dbPath)
  unlinkIfPresent(`${dbPath}-wal`, unlink)
  unlinkIfPresent(`${dbPath}-shm`, unlink)

  if (platform === 'win32') {
    const bakPath = journalDomainCompactionBackupPath(dbPath)
    if (existsSync(dbPath) && existsSync(bakPath)) {
      unlinkIfPresent(bakPath, unlink)
    }
    rename(dbPath, bakPath)
    hooks.onAfterWindowsBackup?.(bakPath, compactPath, dbPath)
    try {
      rename(compactPath, dbPath)
    } catch (swapError) {
      try {
        if (!existsSync(dbPath) && existsSync(bakPath)) {
          rename(bakPath, dbPath)
        }
      } catch (rollbackError) {
        console.warn(
          '[agent-session-journal] swap rollback failed; .bak kept for recovery',
          rollbackError
        )
      }
      throw swapError
    }
    try {
      unlinkIfPresent(bakPath, unlink)
    } catch (error) {
      console.warn('[agent-session-journal] removing swap backup after commit failed', error)
    }
    return
  }

  rename(compactPath, dbPath)
  fsyncDirectory(dbDir, platform)
}
