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

const COMPACT_FILE_PATTERN =
  /^\.journal-domain-compact-([1-9][0-9]*)(?:-[0-9]+)?\.db(?:-wal|-shm|-journal)?$/
const PENDING_COMPACT_FILE = '.journal-domain-compact-pending.db'
const PENDING_MANIFEST_FILE = '.journal-domain-compact-pending.json'
const PENDING_MANIFEST_TMP = '.journal-domain-compact-pending.json.tmp'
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
  verifyBeforeRemovingBackup?: (dbPath: string) => boolean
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

export function journalDomainCompactionTempPath(
  dbPath: string,
  pid = process.pid,
  runId?: number
): string {
  const suffix = runId === undefined ? '' : `-${runId}`
  return join(dirname(dbPath), `.journal-domain-compact-${pid}${suffix}.db`)
}

export function journalDomainCompactionBackupPath(dbPath: string): string {
  return `${dbPath}.bak`
}

export function removeDatabaseWithSidecars(path: string): void {
  for (const suffix of ['', '-wal', '-shm', '-journal'] as const) {
    rmSync(`${path}${suffix}`, { force: true })
  }
}

function isErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}

export function unlinkIfPresent(path: string, unlink: (target: string) => void = unlinkSync): void {
  try {
    unlink(path)
  } catch (error) {
    if (!isErrorCode(error, 'ENOENT')) {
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
  for (const candidate of [
    process.env.SQLITE_TMPDIR,
    process.env.TMPDIR,
    '/var/tmp',
    '/usr/tmp',
    '/tmp'
  ]) {
    if (!candidate) {
      continue
    }
    try {
      if (statSync(candidate).isDirectory()) {
        accessSync(candidate, fsConstants.W_OK | fsConstants.X_OK)
        return candidate
      }
    } catch {
      continue
    }
  }
  return tmpdir()
}

/** Removes `.journal-domain-compact-<deadPid>*.db`, manifest temps, and unmanifested pending copies. */
export function removeAbandonedCompactionFiles(
  directory: string,
  options: { includeCurrentPid?: boolean; currentPid?: number } = {}
): void {
  const currentPid = options.currentPid ?? process.pid
  const hasManifest = existsSync(join(directory, PENDING_MANIFEST_FILE))
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile()) {
      continue
    }
    if (entry.name === PENDING_MANIFEST_TMP) {
      rmSync(join(directory, entry.name), { force: true })
      continue
    }
    if (!hasManifest && entry.name.startsWith(PENDING_COMPACT_FILE)) {
      rmSync(join(directory, entry.name), { force: true })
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

/** Restores a Windows `.bak` database if a crash interrupted a fallback swap, then cleans dead temps. */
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

/** Verifies `stateDirectory` and any distinct temp volume have >= 1.25x DB+WAL bytes free (fail-closed). */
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
  let walSize = 0
  try {
    walSize = stat(`${dbPath}-wal`).size
  } catch (error) {
    if (!isErrorCode(error, 'ENOENT')) {
      throw error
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
  const separateTempDevice = stat(tempDirectory).dev !== stat(stateDirectory).dev
  if (separateTempDevice) {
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

/** Removes empty stale WAL/SHM sidecars only after replacement succeeded. */
export function cleanupEmptyWalSidecars(
  dbPath: string,
  unlink: (target: string) => void = unlinkSync
): void {
  const walPath = `${dbPath}-wal`
  try {
    if (existsSync(walPath) && statSync(walPath).size === 0) {
      unlinkIfPresent(walPath, unlink)
      unlinkIfPresent(`${dbPath}-shm`, unlink)
    }
  } catch {
    /* Best-effort post-swap cleanup; SQLite ignores 0-byte WAL in DELETE mode. */
  }
}
