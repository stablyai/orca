import { constants as fsConstants } from 'node:fs'
import { access, open, readdir, rm, stat, statfs } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Minimum free disk headroom required relative to current live DB + WAL bytes. */
export const JOURNAL_VACUUM_COMPACTION_FREE_RATIO = 1.25

const COMPACT_FILE_PATTERN =
  /^\.journal-domain-compact-([1-9][0-9]*)(?:-[0-9]+)*\.db(?:-wal|-shm|-journal)?$/
const MANIFEST_TEMP_PATTERN =
  /^\.journal-domain-compact-pending\.json\.([1-9][0-9]*)\.[\da-f-]+\.tmp$/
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

export async function removeDatabaseWithSidecars(path: string): Promise<void> {
  for (const suffix of ['', '-wal', '-shm', '-journal'] as const) {
    await rm(`${path}${suffix}`, { force: true })
  }
}

function isErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}

export async function fsyncDirectory(
  directory: string,
  platform = process.platform
): Promise<void> {
  if (platform === 'win32') {
    return
  }
  const handle = await open(directory, 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function resolveSqliteTempDirectory(platform = process.platform): Promise<string> {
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
      if ((await stat(candidate)).isDirectory()) {
        await access(candidate, fsConstants.W_OK | fsConstants.X_OK)
        return candidate
      }
    } catch {
      continue
    }
  }
  return tmpdir()
}

/** Reap only artifacts whose named producer is dead. The swap owner handles shared pending paths. */
export async function removeAbandonedCompactionFiles(
  directory: string,
  isDead = isProcessDead
): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!entry.isFile()) {
      continue
    }
    const owner = COMPACT_FILE_PATTERN.exec(entry.name) ?? MANIFEST_TEMP_PATTERN.exec(entry.name)
    if (owner && isDead(Number(owner[1]))) {
      await rm(join(directory, entry.name), { force: true })
    }
  }
}

/** Verifies `stateDirectory` and any distinct temp volume have >= 1.25x DB+WAL bytes free (fail-closed). */
export async function checkJournalVacuumDiskSpace(
  dbPath: string,
  stateDirectory: string,
  options: {
    platform?: NodeJS.Platform
    statfs?: (path: string) => Promise<{ bavail: number | bigint; bsize: number | bigint }>
    stat?: (path: string) => Promise<{ size: number; dev: number }>
    tempDirectory?: string
  } = {}
): Promise<JournalVacuumDiskSpaceCheck> {
  const statFile = options.stat ?? stat
  const statVolume = options.statfs ?? statfs
  const dbSize = (await statFile(dbPath)).size
  let walSize = 0
  try {
    walSize = (await statFile(`${dbPath}-wal`)).size
  } catch (error) {
    if (!isErrorCode(error, 'ENOENT')) {
      throw error
    }
  }
  const currentDbBytes = dbSize + walSize
  const requiredBytes = Math.ceil(currentDbBytes * JOURNAL_VACUUM_COMPACTION_FREE_RATIO)
  const dbFs = await statVolume(stateDirectory)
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
  const tempDirectory =
    options.tempDirectory ?? (await resolveSqliteTempDirectory(options.platform))
  const [tempStat, stateStat] = await Promise.all([
    statFile(tempDirectory),
    statFile(stateDirectory)
  ])
  const separateTempDevice = tempStat.dev !== stateStat.dev
  if (separateTempDevice) {
    const tempFs = await statVolume(tempDirectory)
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
